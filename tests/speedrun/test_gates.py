"""Speedrun challenge/hint gates, hint release rules, setup wizard, anti-cheat."""

from CTFd.models import AntiCheatEvents, Challenges, Users, db
from CTFd.plugins.speedrun import engine
from CTFd.utils import get_config, set_config
from tests.helpers import (
    create_ctfd,
    destroy_ctfd,
    gen_award,
    gen_challenge,
    gen_flag,
    gen_hint,
    gen_solve,
    gen_team,
    gen_user,
    login_as_user,
    register_user,
)
from tests.speedrun.helpers import (
    admin_action,
    attempt,
    clock,
    gen_category,
    list_names,
    make_app,
    move,
    ms,
    state,
    write_file,
)


def _hint_ids(client, challenge_id):
    r = client.get(f"/api/v1/challenges/{challenge_id}")
    assert r.status_code == 200
    return [h["id"] for h in r.get_json()["data"]["hints"]]


def _file(challenge_id):
    return Challenges.query.get(challenge_id).files[0].location


def _unlock(client, hint_id):
    return client.post("/api/v1/unlocks", json={"target": hint_id, "type": "hints"})


def test_jeopardy_default_gates_are_noops():
    """Plugin loaded, game_mode left at the setup default: nothing changes."""
    app = create_ctfd(enable_plugins=True)
    with app.app_context():
        assert get_config("game_mode") == "jeopardy"
        a_id = gen_challenge(db, name="a", category="A").id
        gen_flag(db, challenge_id=a_id, content="flag")
        gen_challenge(db, name="b", category="B")
        hint = gen_hint(db, challenge_id=a_id).id
        location = write_file(app, db, a_id, "a.txt")
        register_user(app)
        client = login_as_user(app)
        assert list_names(client) == ["a", "b"]
        assert _hint_ids(client, a_id) == [hint]
        assert client.get(f"/api/v1/hints/{hint}").status_code == 200
        assert client.get(f"/files/{location}").status_code == 200
        assert client.get(f"/api/v1/challenges/{a_id}/solves").status_code == 200
        r = attempt(client, a_id)
        assert r.get_json()["data"]["status"] == "correct"
        assert state(client)["enabled"] is False
        # Even with a (stale) running speedrun state, jeopardy ignores it
        engine.run_action("start")
        assert list_names(client) == ["a", "b"]
    destroy_ctfd(app)


def test_only_current_category_visible_and_solvable():
    app = make_app(lead_in_seconds=60, wave_seconds=100, rest_seconds=30)
    with app.app_context(), clock() as frozen:
        a_ids = gen_category(db, "A", with_file=True, app=app)
        b_ids = gen_category(db, "B", with_file=True, app=app)
        files = {cid: _file(cid) for cid in a_ids + b_ids}
        a_hint = gen_hint(db, challenge_id=a_ids[0]).id
        b_hint = gen_hint(db, challenge_id=b_ids[0]).id
        set_config("challenge_visibility", "private")
        register_user(app)
        user = login_as_user(app)

        def nothing_visible():
            assert list_names(user) == []
            for cid in a_ids + b_ids:
                assert user.get(f"/api/v1/challenges/{cid}").status_code == 404
                assert user.get(f"/api/v1/challenges/{cid}/solves").status_code == 404
                assert attempt(user, cid, "wrong").status_code == 404
                assert user.get(f"/files/{files[cid]}").status_code == 404
            for hid in (a_hint, b_hint):
                assert user.get(f"/api/v1/hints/{hid}").status_code == 404
                assert _unlock(user, hid).status_code == 404

        # idle
        nothing_visible()

        admin = login_as_user(app, "admin")
        admin_action(admin, "force", {"category": "A"})
        admin_action(admin, "start")
        # lead-in
        nothing_visible()

        move(frozen, 60)  # wave 1: A
        assert list_names(user) == ["A-0", "A-1"]
        assert user.get(f"/api/v1/challenges/{a_ids[0]}").status_code == 200
        assert user.get(f"/api/v1/challenges/{a_ids[0]}/solves").status_code == 200
        assert user.get(f"/files/{files[a_ids[0]]}").status_code == 200
        for cid in b_ids:
            assert user.get(f"/api/v1/challenges/{cid}").status_code == 404
            assert attempt(user, cid).status_code == 404
            assert user.get(f"/files/{files[cid]}").status_code == 404
        assert user.get(f"/api/v1/hints/{b_hint}").status_code == 404
        assert _unlock(user, b_hint).status_code == 404
        r = attempt(user, a_ids[0])
        assert r.status_code == 200 and r.get_json()["data"]["status"] == "correct"

        move(frozen, 165)  # rest
        nothing_visible()

        move(frozen, 190)  # wave 2: B; A is closed forever
        assert list_names(user) == ["B-0", "B-1"]
        assert user.get(f"/api/v1/challenges/{a_ids[1]}").status_code == 404
        assert attempt(user, a_ids[1]).status_code == 404
        assert user.get(f"/files/{files[a_ids[1]]}").status_code == 404
        assert user.get(f"/api/v1/challenges/{b_ids[0]}").status_code == 200

        move(frozen, 1000)  # ended
        assert state(user)["status"] == "ended"
        nothing_visible()
    destroy_ctfd(app)


def test_public_visibility_anonymous_is_gated_too():
    app = make_app(lead_in_seconds=0)
    with app.app_context(), clock():
        a_ids = gen_category(db, "A", n=1, with_file=True, app=app)
        location = _file(a_ids[0])
        set_config("challenge_visibility", "public")
        anon = app.test_client()
        assert list_names(anon) == []
        assert anon.get(f"/api/v1/challenges/{a_ids[0]}").status_code == 404
        assert anon.get(f"/files/{location}").status_code == 404
        engine.run_action("start")
        assert list_names(anon) == ["A-0"]
        assert anon.get(f"/files/{location}").status_code == 200
    destroy_ctfd(app)


def test_admin_bypasses_gates():
    app = make_app(hint_marks=[10, 20])
    with app.app_context(), clock():
        a_ids = gen_category(db, "A", with_file=True, app=app)
        gen_category(db, "B")
        hint = gen_hint(db, challenge_id=a_ids[0]).id
        location = _file(a_ids[0])
        admin = login_as_user(app, "admin")
        # idle: everything still visible to admins
        assert list_names(admin) == ["A-0", "A-1", "B-0", "B-1"]
        assert _hint_ids(admin, a_ids[0]) == [hint]
        assert admin.get(f"/api/v1/hints/{hint}").status_code == 200
        assert admin.get(f"/files/{location}").status_code == 200
        r = attempt(admin, a_ids[0])
        assert r.status_code == 200 and r.get_json()["data"]["status"] == "correct"
    destroy_ctfd(app)


def test_hint_marks_release_by_wave_time():
    app = make_app(lead_in_seconds=0, wave_seconds=100, hint_marks=[10, 20])
    with app.app_context(), clock() as frozen:
        (cid,) = gen_category(db, "A", n=1)
        h0 = gen_hint(db, challenge_id=cid, content="h0").id
        h1 = gen_hint(db, challenge_id=cid, content="h1").id
        h2 = gen_hint(db, challenge_id=cid, content="h2").id  # beyond marks: last mark
        register_user(app)
        user = login_as_user(app)
        engine.run_action("start")

        move(frozen, 5)
        assert _hint_ids(user, cid) == []
        assert user.get(f"/api/v1/hints/{h0}").status_code == 404
        assert _unlock(user, h0).status_code == 404
        assert state(user)["next_hint_at"] == ms(10)

        move(frozen, 10)
        assert _hint_ids(user, cid) == [h0]
        assert user.get(f"/api/v1/hints/{h0}").status_code == 200
        assert user.get(f"/api/v1/hints/{h1}").status_code == 404
        assert state(user)["next_hint_at"] == ms(20)

        move(frozen, 20)
        assert _hint_ids(user, cid) == [h0, h1, h2]
        assert state(user)["next_hint_at"] is None
        r = _unlock(user, h1)  # free hint
        assert r.status_code == 200
        r = user.get(f"/api/v1/hints/{h1}")
        assert r.get_json()["data"]["content"] == "h1"
    destroy_ctfd(app)


def test_no_hint_marks_means_normal_hints():
    app = make_app(lead_in_seconds=0, hint_marks=[])
    with app.app_context(), clock():
        (cid,) = gen_category(db, "A", n=1)
        h0 = gen_hint(db, challenge_id=cid).id
        register_user(app)
        user = login_as_user(app)
        engine.run_action("start")
        assert _hint_ids(user, cid) == [h0]
        assert state(user)["next_hint_at"] is None
    destroy_ctfd(app)


def test_paid_hint_after_release_costs_points():
    app = make_app(lead_in_seconds=0, hint_marks=[10])
    with app.app_context(), clock() as frozen:
        (cid,) = gen_category(db, "A", n=1)
        hint = gen_hint(db, challenge_id=cid, content="paid", cost=50).id
        register_user(app)
        gen_award(db, user_id=2, value=100)
        user = login_as_user(app)
        engine.run_action("start")

        move(frozen, 9)
        assert _unlock(user, hint).status_code == 404
        move(frozen, 10)
        r = user.get(f"/api/v1/hints/{hint}")
        assert r.status_code == 200 and "content" not in r.get_json()["data"]
        r = _unlock(user, hint)
        assert r.status_code == 200, r.get_json()
        r = user.get(f"/api/v1/hints/{hint}")
        assert r.get_json()["data"]["content"] == "paid"
        assert Users.query.get(2).get_score(admin=True) == 50
    destroy_ctfd(app)


def test_hint_never_released_after_first_solve():
    """Hint 2 never appears if the challenge was solved before its mark;
    hint 1, released earlier, stays."""
    app = make_app(lead_in_seconds=0, wave_seconds=100, hint_marks=[10, 20])
    with app.app_context(), clock() as frozen:
        x, y, z = gen_category(db, "A", n=3)
        x0 = gen_hint(db, challenge_id=x).id
        x1 = gen_hint(db, challenge_id=x).id
        y0 = gen_hint(db, challenge_id=y).id
        z0 = gen_hint(db, challenge_id=z).id
        register_user(app, name="solver", email="solver@examplectf.com")
        register_user(app, name="other", email="other@examplectf.com")
        hidden = gen_user(db, name="hidden", email="hidden@examplectf.com", hidden=True)
        hidden_id = hidden.id
        solver_id = Users.query.filter_by(name="solver").first().id
        solver = login_as_user(app, "solver")
        other = login_as_user(app, "other")
        admin = login_as_user(app, "admin")
        engine.run_action("start")

        move(frozen, 5)
        # y solved before its first mark: its hint never shows up
        # (gen_solve: Solves.date's column default is bound to the real clock,
        # so solves made through the API are not frozen by freezegun)
        gen_solve(db, user_id=solver_id, challenge_id=y)
        # z only solved by a hidden account and an admin: does not count
        gen_solve(db, user_id=hidden_id, challenge_id=z)
        gen_solve(db, user_id=1, challenge_id=z)  # admin

        move(frozen, 10)
        assert _hint_ids(other, x) == [x0]
        assert _hint_ids(other, y) == []
        assert _hint_ids(other, z) == [z0]
        assert other.get(f"/api/v1/hints/{y0}").status_code == 404
        assert _unlock(other, y0).status_code == 404

        move(frozen, 15)  # x solved between mark 1 (10) and mark 2 (20)
        gen_solve(db, user_id=solver_id, challenge_id=x)

        move(frozen, 25)
        for client in (other, solver):
            assert _hint_ids(client, x) == [x0]
            assert client.get(f"/api/v1/hints/{x0}").status_code == 200
            assert client.get(f"/api/v1/hints/{x1}").status_code == 404
            assert _unlock(client, x1).status_code == 404
        # Admins still see every hint
        assert _hint_ids(admin, x) == [x0, x1]
    destroy_ctfd(app)


def test_hints_released_counts_what_the_gate_lets_through():
    """state.hints_released: the wave's released hints, so the client can announce a
    hint drop. A mark that releases nothing (challenge solved first) adds nothing;
    outside a running wave it is None."""
    app = make_app(
        lead_in_seconds=0, wave_seconds=100, rest_seconds=50, hint_marks=[10, 20]
    )
    with app.app_context(), clock() as frozen:
        x, y = gen_category(db, "A", n=2)
        gen_hint(db, challenge_id=x)
        gen_hint(db, challenge_id=x)
        gen_hint(db, challenge_id=y)
        gen_hint(db, challenge_id=y)
        gen_category(db, "B", n=1)
        register_user(app)
        solver_id = Users.query.filter_by(name="user").first().id
        user = login_as_user(app)
        assert state(user)["hints_released"] is None  # idle
        assert state(user)["latest_hint"] is None
        engine.run_action("force", {"category": "A"})
        engine.run_action("start")

        move(frozen, 5)
        s = state(user)
        assert (s["hints_released"], s["latest_hint"]) == (0, None)
        move(frozen, 10)
        s = state(user)
        assert (s["hints_released"], s["latest_hint"]) == (2, 1)  # hint 1 of x and y
        gen_solve(db, user_id=solver_id, challenge_id=y)  # y solved before mark 2
        move(frozen, 20)
        s = state(user)
        assert (s["hints_released"], s["latest_hint"]) == (3, 2)  # only x's hint 2
        engine.run_action("pause")
        assert state(user)["hints_released"] is None
    destroy_ctfd(app)


def test_banned_team_solve_does_not_block_hints_in_teams_mode():
    app = make_app(user_mode="teams", lead_in_seconds=0, hint_marks=[10])
    with app.app_context(), clock() as frozen:
        (cid,) = gen_category(db, "A", n=1)
        h0 = gen_hint(db, challenge_id=cid).id
        banned = gen_team(db, name="banned", email="b@examplectf.com", banned=True)
        good = gen_team(db, name="good", email="g@examplectf.com")
        banned_member = banned.members[0].id
        banned_id = banned.id
        good_member = good.members[0]
        good_member_name = good_member.name
        good_member.password = "password"
        db.session.commit()
        player = login_as_user(app, good_member_name)
        engine.run_action("start")

        move(frozen, 5)
        assert list_names(player) == ["A-0"]
        gen_solve(db, user_id=banned_member, team_id=banned_id, challenge_id=cid)
        move(frozen, 10)
        assert _hint_ids(player, cid) == [h0]
    destroy_ctfd(app)


def test_pause_hides_everything_and_freezes_hint_marks():
    app = make_app(lead_in_seconds=0, wave_seconds=100, hint_marks=[10, 20])
    with app.app_context(), clock() as frozen:
        p, q = gen_category(db, "A", n=2, with_file=True, app=app)
        gen_category(db, "B", n=1)
        p0 = gen_hint(db, challenge_id=p).id
        p1 = gen_hint(db, challenge_id=p).id
        q0 = gen_hint(db, challenge_id=q).id
        q1 = gen_hint(db, challenge_id=q).id
        q_file = _file(q)
        register_user(app)
        user = login_as_user(app)
        admin = login_as_user(app, "admin")
        admin_action(admin, "force", {"category": "A"})
        engine.run_action("start")

        move(frozen, 10)
        assert _hint_ids(user, p) == [p0]
        move(frozen, 12)
        gen_solve(db, user_id=2, challenge_id=p)  # frozen-clock solve date

        move(frozen, 15)
        admin_action(admin, "pause")
        move(frozen, 115)
        # Paused: hidden exactly like a rest, for every challenge and hint
        assert list_names(user) == []
        for cid in (p, q):
            assert user.get(f"/api/v1/challenges/{cid}").status_code == 404
            assert user.get(f"/api/v1/challenges/{cid}/solves").status_code == 404
            assert attempt(user, cid).status_code == 404
        assert user.get(f"/files/{q_file}").status_code == 404
        for hid in (p0, q0):
            assert user.get(f"/api/v1/hints/{hid}").status_code == 404
            assert _unlock(user, hid).status_code == 404
        assert state(user)["next_hint_at"] is None
        # Admins are unaffected
        assert list_names(admin) == ["A-0", "A-1", "B-0"]
        assert _hint_ids(admin, q) == [q0, q1]
        assert admin.get(f"/files/{q_file}").status_code == 200

        s = admin_action(admin, "resume").get_json()["data"]
        assert s["phase_started_at"] == ms(100)
        assert list_names(user) == ["A-0", "A-1"]
        assert user.get(f"/files/{q_file}").status_code == 200
        # The wave clock was frozen at 15s: mark 2 (20s) is now at 120s
        assert _hint_ids(user, q) == [q0]
        assert state(user)["next_hint_at"] == ms(120)

        move(frozen, 119)
        assert _hint_ids(user, q) == [q0]
        move(frozen, 120)
        assert _hint_ids(user, q) == [q0, q1]
        # p was solved at 12s wall-clock: after its first hint (released at 10s,
        # stays) but before the second mark (wall-clock 120s): never released
        assert _hint_ids(user, p) == [p0]
        assert user.get(f"/api/v1/hints/{p1}").status_code == 404
        assert attempt(user, q).get_json()["data"]["status"] == "correct"
    destroy_ctfd(app)


def test_setup_wizard_saves_game_mode():
    app = create_ctfd(setup=False)
    with app.app_context():
        with app.test_client() as client:
            r = client.get("/setup")
            body = r.get_data(as_text=True)
            assert 'name="game_mode"' in body
            assert 'value="speedrun"' in body
            with client.session_transaction() as sess:
                data = {
                    "ctf_name": "CTFd",
                    "ctf_description": "d",
                    "name": "admin",
                    "email": "admin@examplectf.com",
                    "password": "password",
                    "user_mode": "users",
                    "game_mode": "speedrun",
                    "nonce": sess.get("nonce"),
                }
            client.post("/setup", data=data)
        assert get_config("game_mode") == "speedrun"
    destroy_ctfd(app)

    app = create_ctfd(setup=False)
    with app.app_context():
        with app.test_client() as client:
            client.get("/setup")
            with client.session_transaction() as sess:
                data = {
                    "ctf_name": "CTFd",
                    "name": "admin",
                    "email": "admin@examplectf.com",
                    "password": "password",
                    "user_mode": "users",
                    "game_mode": "bogus",
                    "nonce": sess.get("nonce"),
                }
            client.post("/setup", data=data)
        assert get_config("game_mode") == "jeopardy"
    destroy_ctfd(app)


def _fast_solve_events():
    return AntiCheatEvents.query.filter(
        AntiCheatEvents.type.in_(
            ["solve_without_open", "fast_solve_after_open", "solve_without_download"]
        )
    ).count()


def test_fast_solve_detector_skipped_in_speedrun():
    app = make_app(lead_in_seconds=0)
    with app.app_context(), clock():
        a_ids = gen_category(db, "A", n=2)
        register_user(app)
        user = login_as_user(app)
        engine.run_action("start")
        # Solved through the API without opening it: normally flagged
        assert attempt(user, a_ids[0]).get_json()["data"]["status"] == "correct"
        assert _fast_solve_events() == 0

        # The speedrun setting can turn the detector back on
        from CTFd.plugins.speedrun.settings import save_settings

        save_settings({"disable_fast_solve_detector": False})
        assert attempt(user, a_ids[1]).get_json()["data"]["status"] == "correct"
        assert _fast_solve_events() == 1
    destroy_ctfd(app)


def test_fast_solve_detector_runs_in_jeopardy():
    app = make_app(game_mode="jeopardy")
    with app.app_context():
        (cid,) = gen_category(db, "A", n=1)
        register_user(app)
        user = login_as_user(app)
        assert attempt(user, cid).get_json()["data"]["status"] == "correct"
        assert _fast_solve_events() == 1
    destroy_ctfd(app)
