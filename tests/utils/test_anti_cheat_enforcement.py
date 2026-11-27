import datetime

from CTFd.models import AntiCheatEvents, Solves, db
from CTFd.utils import set_config
from CTFd.utils.anti_cheat import (
    DEVICE_COOKIE,
    add_challenge_block,
    add_honeypot_flag,
    classify_user_agent,
    fast_solve_bursts,
    save_lockout_settings,
    set_unique_flag_challenges,
)
from tests.helpers import (
    create_ctfd,
    destroy_ctfd,
    gen_challenge,
    gen_flag,
    gen_user,
    login_as_user,
    register_user,
)


def _attempt(client, challenge_id, flag):
    return client.post(
        "/api/v1/challenges/attempt",
        json={"challenge_id": challenge_id, "submission": flag},
    )


def test_honeypot_flag_is_recorded_and_looks_incorrect():
    app = create_ctfd()
    try:
        with app.app_context():
            chal = gen_challenge(db)
            cid = chal.id
            gen_flag(db, cid, content="NCW{real}")
            add_honeypot_flag("NCW{decoy}", None, "html comment")
            register_user(app)
            with login_as_user(app) as client:
                r = _attempt(client, cid, "NCW{decoy}")
                assert r.get_json()["data"]["status"] == "incorrect"
            event = AntiCheatEvents.query.filter_by(type="honeypot_flag").one()
            assert event.severity == "high"
            assert event.challenge_id == cid
            assert "html comment" in event.details
    finally:
        destroy_ctfd(app)


def test_unique_flag_sharing_between_accounts():
    app = create_ctfd()
    try:
        with app.app_context():
            chal = gen_challenge(db)
            cid = chal.id
            gen_flag(db, cid, content=r"NCW\{u_[0-9a-f]{4}\}", type="regex")
            set_unique_flag_challenges([cid])
            register_user(app, name="first", email="first@examplectf.com")
            register_user(app, name="second", email="second@examplectf.com")
            with login_as_user(app, "first") as client:
                assert _attempt(client, cid, "NCW{u_abcd}").get_json()["data"]["status"] == "correct"
            assert AntiCheatEvents.query.filter_by(type="flag_sharing").count() == 0
            with login_as_user(app, "second") as client:
                assert _attempt(client, cid, "NCW{u_abcd}").get_json()["data"]["status"] == "correct"
            event = AntiCheatEvents.query.filter_by(type="flag_sharing").one()
            assert event.severity == "high"
            assert "first solved by user 2" in event.details
    finally:
        destroy_ctfd(app)


def test_flag_lockout_blocks_further_attempts_until_lifted():
    app = create_ctfd()
    try:
        with app.app_context():
            chal = gen_challenge(db)
            cid = chal.id
            gen_flag(db, cid, content="NCW{real}")
            save_lockout_settings(True, {"threshold": 5, "window": 300, "duration": 600})
            register_user(app)
            with login_as_user(app) as client:
                for i in range(5):
                    assert _attempt(client, cid, f"NCW{{guess_{i}}}").get_json()["data"]["status"] == "incorrect"
                r = _attempt(client, cid, "NCW{real}")
                assert r.status_code == 429
                assert r.get_json()["data"]["status"] == "ratelimited"

                lock = AntiCheatEvents.query.filter_by(type="flag_lockout").one()
                lock.reviewed = True
                db.session.commit()
                assert _attempt(client, cid, "NCW{real}").get_json()["data"]["status"] == "correct"
    finally:
        destroy_ctfd(app)


def test_challenge_block_hides_and_refuses():
    app = create_ctfd()
    try:
        with app.app_context():
            chal = gen_challenge(db)
            cid = chal.id
            other_id = gen_challenge(db, name="other").id
            gen_flag(db, cid, content="NCW{real}")
            register_user(app)
            add_challenge_block(cid, 2, "revoked for sharing")
            with login_as_user(app) as client:
                ids = [c["id"] for c in client.get("/api/v1/challenges").get_json()["data"]]
                assert cid not in ids and other_id in ids
                assert client.get(f"/api/v1/challenges/{cid}").status_code == 404
                assert _attempt(client, cid, "NCW{real}").status_code == 404
    finally:
        destroy_ctfd(app)


def test_fast_solve_bursts_and_ignored_challenges():
    app = create_ctfd()
    try:
        with app.app_context():
            user = gen_user(db)
            chals = [gen_challenge(db, name=f"c{i}") for i in range(4)]
            start = datetime.datetime(2026, 1, 1, 12, 0, 0)
            for i, chal in enumerate(chals):
                db.session.add(Solves(user_id=user.id, challenge_id=chal.id, provided="x",
                                      date=start + datetime.timedelta(seconds=20 * i)))
            db.session.commit()
            bursts = fast_solve_bursts()
            assert len(bursts) == 1 and len(bursts[0]["solves"]) == 4
            set_config("anti_cheat_fast_solve_ignored", "[%d, %d]" % (chals[0].id, chals[1].id))
            assert fast_solve_bursts() == []
    finally:
        destroy_ctfd(app)


def test_classify_user_agent():
    assert classify_user_agent("python-requests/2.32.3") == ("automation", "python-requests")
    assert classify_user_agent("Mozilla/5.0 (compatible; ChatGPT-User/1.0)")[0] == "ai"
    assert classify_user_agent("Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0 Safari/537.36") is None
    assert classify_user_agent(None) == ("automation", "no User-Agent")


def test_device_cookie_is_set_once():
    app = create_ctfd()
    try:
        with app.app_context():
            with app.test_client() as client:
                r = client.get("/login")
                cookie = [h for h in r.headers.getlist("Set-Cookie") if h.startswith(DEVICE_COOKIE + "=")]
                assert cookie and "HttpOnly" in cookie[0]
                r = client.get("/login")
                assert not [h for h in r.headers.getlist("Set-Cookie") if h.startswith(DEVICE_COOKIE + "=")]
    finally:
        destroy_ctfd(app)


def test_admin_anti_cheat_pages_render():
    app = create_ctfd()
    try:
        with app.app_context():
            cid = gen_challenge(db).id
            register_user(app)
            db.session.add(AntiCheatEvents(type="honeypot_flag", severity="high", details="x",
                                           user_id=2, challenge_id=cid))
            db.session.commit()
            with login_as_user(app, "admin") as client:
                for path in ["/admin/anti-cheat", "/admin/anti-cheat/accounts",
                             "/admin/anti-cheat/accounts/2", "/admin/anti-cheat/fast-solves",
                             "/admin/anti-cheat/settings"]:
                    assert client.get(path).status_code == 200, path
                with client.session_transaction() as sess:
                    nonce = sess.get("nonce")
                r = client.post("/admin/anti-cheat/settings",
                                data={"action": "honeypot-add", "flag": "NCW{d}", "nonce": nonce})
                assert r.status_code == 302
                assert "NCW{d}" in client.get("/admin/anti-cheat/settings").get_data(as_text=True)
    finally:
        destroy_ctfd(app)
