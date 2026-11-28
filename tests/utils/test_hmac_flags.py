import hashlib
import hmac

from CTFd.models import AntiCheatEvents, Flags, Users, db
from CTFd.plugins.flags import (
    get_flag_class,
    hmac_flag_suffix,
    hmac_flag_suffix_of,
    render_hmac_flag,
)
from CTFd.utils.anti_cheat import (
    hmac_flag_challenges,
    manual_unique_flag_challenges,
    unique_flag_challenges,
)
from tests.helpers import (
    create_ctfd,
    destroy_ctfd,
    gen_challenge,
    gen_flag,
    gen_team,
    login_as_user,
    register_user,
)

TEMPLATE = "NCW26{base_{suffix}}"
SECRET = "s3cret"


def _attempt(client, challenge_id, flag):
    return client.post(
        "/api/v1/challenges/attempt",
        json={"challenge_id": challenge_id, "submission": flag},
    ).get_json()["data"]


def _user_id(name):
    return Users.query.filter_by(name=name).first().id


def test_hmac_flag_helpers():
    suffix = hmac_flag_suffix(SECRET, 2)
    assert suffix == hmac.new(b"s3cret", b"2", hashlib.sha256).hexdigest()[:16]
    flag = render_hmac_flag(TEMPLATE, SECRET, 2)
    assert flag == "NCW26{base_" + suffix + "}"
    assert hmac_flag_suffix_of(TEMPLATE, flag) == suffix
    assert hmac_flag_suffix_of(TEMPLATE, "NCW26{base_short}") is None
    assert hmac_flag_suffix_of(TEMPLATE, "NCW26{base_" + suffix.upper() + "}") is None
    assert hmac_flag_suffix_of(TEMPLATE, "XXXXX{base_" + suffix + "}") is None
    assert hmac_flag_suffix_of("no placeholder", flag) is None
    assert get_flag_class("hmac").name == "hmac"


def test_hmac_flag_only_accepts_own_flag_and_reports_owner_users_mode():
    app = create_ctfd()
    try:
        with app.app_context():
            cid = gen_challenge(db).id
            gen_flag(db, cid, content=TEMPLATE, type="hmac", data=SECRET)
            register_user(app, name="first", email="first@examplectf.com")
            register_user(app, name="second", email="second@examplectf.com")
            first_id, second_id = _user_id("first"), _user_id("second")
            first_flag = render_hmac_flag(TEMPLATE, SECRET, first_id)
            second_flag = render_hmac_flag(TEMPLATE, SECRET, second_id)
            assert first_flag != second_flag

            # second submits first's flag before first ever submitted it
            with login_as_user(app, "second") as client:
                assert _attempt(client, cid, first_flag)["status"] == "incorrect"
            event = AntiCheatEvents.query.filter_by(type="flag_sharing").one()
            assert event.severity == "high"
            assert event.user_id == second_id
            assert "HMAC flag of user {}".format(first_id) in event.details

            with login_as_user(app, "second") as client:
                assert _attempt(client, cid, second_flag)["status"] == "correct"
            with login_as_user(app, "first") as client:
                assert _attempt(client, cid, first_flag)["status"] == "correct"
            # own flags never count as sharing
            assert AntiCheatEvents.query.filter_by(type="flag_sharing").count() == 1
    finally:
        destroy_ctfd(app)


def test_hmac_flag_is_per_team_in_teams_mode():
    app = create_ctfd(user_mode="teams")
    try:
        with app.app_context():
            cid = gen_challenge(db).id
            gen_flag(db, cid, content=TEMPLATE, type="hmac", data=SECRET)
            red = gen_team(db, name="Red", email="red@examplectf.com", member_count=2)
            blue = gen_team(
                db, name="Blue", email="blue@examplectf.com", member_count=1
            )
            red_id, blue_id = red.id, blue.id
            red_second = red.members[1].name
            blue_member = blue.members[0].name
            red_flag = render_hmac_flag(TEMPLATE, SECRET, red_id)

            # any member of the team gets the team's flag (suffix uses the team id)
            with login_as_user(app, red_second) as client:
                assert _attempt(client, cid, red_flag)["status"] == "correct"
            with login_as_user(app, blue_member) as client:
                assert _attempt(client, cid, red_flag)["status"] == "incorrect"
                blue_flag = render_hmac_flag(TEMPLATE, SECRET, blue_id)
                assert _attempt(client, cid, blue_flag)["status"] == "correct"

            event = AntiCheatEvents.query.filter_by(type="flag_sharing").one()
            assert event.team_id == blue_id
            assert "team {}".format(red_id) in event.details
    finally:
        destroy_ctfd(app)


def test_misconfigured_hmac_flag_is_incorrect_with_message():
    app = create_ctfd()
    try:
        with app.app_context():
            cid = gen_challenge(db).id
            gen_flag(db, cid, content="NCW26{no_placeholder}", type="hmac", data=SECRET)
            register_user(app)
            with login_as_user(app) as client:
                data = _attempt(client, cid, "NCW26{no_placeholder}")
            assert data["status"] == "incorrect"
            assert "misconfigured" in data["message"]
    finally:
        destroy_ctfd(app)


def test_hmac_flag_type_via_admin_api():
    # plugins on, so the flag plugin serves its admin editor templates
    app = create_ctfd(enable_plugins=True)
    try:
        with app.app_context():
            cid = gen_challenge(db).id
            with login_as_user(app, "admin") as client:
                types = client.get("/api/v1/flags/types").get_json()["data"]
                assert types["hmac"]["templates"]["create"].endswith("hmac/create.html")
                r = client.post(
                    "/api/v1/flags",
                    json={
                        "challenge_id": cid,
                        "type": "hmac",
                        "content": TEMPLATE,
                        "data": SECRET,
                    },
                )
                assert r.status_code == 200
                assert (
                    client.get("/plugins/flags/assets/hmac/create.html").status_code
                    == 200
                )
            flag = Flags.query.filter_by(challenge_id=cid).one()
            assert (flag.type, flag.content, flag.data) == ("hmac", TEMPLATE, SECRET)
    finally:
        destroy_ctfd(app)


def test_hmac_challenges_are_always_unique_flag_challenges():
    app = create_ctfd()
    try:
        with app.app_context():
            hmac_cid = gen_challenge(db, name="hmac chal").id
            gen_flag(db, hmac_cid, content=TEMPLATE, type="hmac", data=SECRET)
            static_cid = gen_challenge(db, name="static chal").id
            gen_flag(db, static_cid, content="NCW26{static}")

            assert hmac_flag_challenges() == {hmac_cid}
            assert manual_unique_flag_challenges() == set()
            assert unique_flag_challenges() == {hmac_cid}

            with login_as_user(app, "admin") as client:
                page = client.get("/admin/anti-cheat/settings")
                assert page.status_code == 200
                html = page.get_data(as_text=True)
                assert 'id="uf-{}" checked disabled'.format(hmac_cid) in html
                assert "type: hmac" in html
                assert 'content: "NCW26{base_{suffix}}"' in html

                with client.session_transaction() as sess:
                    nonce = sess.get("nonce")
                r = client.post(
                    "/admin/anti-cheat/settings",
                    data={
                        "action": "unique-flags",
                        "nonce": nonce,
                        "challenge_id": [str(static_cid)],
                    },
                )
                assert r.status_code == 302

            # saving the form (hmac checkbox is disabled, so not submitted) keeps it automatic
            assert manual_unique_flag_challenges() == {static_cid}
            assert unique_flag_challenges() == {hmac_cid, static_cid}
    finally:
        destroy_ctfd(app)
