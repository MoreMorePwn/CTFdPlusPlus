"""Regression tests for the speedrun security/bug review (fixed behaviour)."""

import datetime
import json
from unittest.mock import patch

from sqlalchemy.exc import OperationalError

from CTFd.models import Awards, Challenges, Users, db
from CTFd.plugins.speedrun import engine
from CTFd.plugins.speedrun.bonuses import award_solve_bonus
from CTFd.plugins.speedrun.models import SpeedrunSolveBonus
from CTFd.plugins.speedrun.settings import get_settings, save_settings
from CTFd.utils import get_config, set_config
from tests.helpers import (
    destroy_ctfd,
    gen_challenge,
    gen_module,
    gen_solution,
    gen_solve,
    gen_user,
    login_as_user,
    register_user,
)
from tests.speedrun.helpers import (
    admin_action,
    attempt,
    clock,
    gen_category,
    make_app,
    move,
    state,
)


def _players(app, n):
    out = []
    for i in range(1, n + 1):
        register_user(app, name=f"p{i}", email=f"p{i}@examplectf.com")
        out.append(login_as_user(app, f"p{i}"))
    return out


def _uid(name):
    return Users.query.filter_by(name=name).first().id


# 1. Unreleased / module-restricted / category-less challenges are never drawn


def test_scheduled_category_not_drawn_or_leaked_until_released():
    app = make_app(lead_in_seconds=600, wave_seconds=100, rest_seconds=30)
    with app.app_context(), clock() as frozen:
        gen_category(db, "A", n=1)
        later = gen_challenge(db, name="secret", category="UnreleasedSecretCat")
        later.scheduled_at = datetime.datetime.utcnow() + datetime.timedelta(
            seconds=650
        )
        db.session.commit()
        register_user(app)
        client = login_as_user(app)
        admin = login_as_user(app, "admin")

        r = admin_action(admin, "force", {"category": "UnreleasedSecretCat"})
        assert r.status_code == 400
        admin_action(admin, "start")
        s = state(client)
        dumped = json.dumps(s)
        assert "UnreleasedSecretCat" not in dumped
        assert s["spin"]["candidates"] == ["A"] and s["wave"]["total"] == 1
        settings = admin.get("/api/v1/speedrun/admin/settings").get_json()["data"]
        cats = {c["name"]: c for c in settings["categories"]}
        assert cats["UnreleasedSecretCat"]["visible_challenges"] == 0
        assert cats["UnreleasedSecretCat"]["total_challenges"] == 1

        # Once released it joins the pool (drawn at the next spin)
        move(frozen, 700)  # wave A: 600-700 -> rest spin at 700
        s = state(client)
        assert s["phase"] == "rest"
        assert s["upcoming_category"] == "UnreleasedSecretCat"
    destroy_ctfd(app)


def test_module_restricted_and_uncategorised_challenges_never_drawn():
    app = make_app(lead_in_seconds=600)
    with app.app_context():
        gen_category(db, "A", n=1)
        module = gen_module(db, name="vip")
        vip = gen_challenge(db, name="vip-chal", category="VIPOnly")
        vip.module_id = module.id
        gen_challenge(db, name="no-cat", category=None)
        gen_challenge(db, name="empty-cat", category="")
        db.session.commit()
        register_user(app)
        client = login_as_user(app)
        engine.run_action("start")
        s = state(client)
        assert s["spin"]["candidates"] == ["A"]
        assert "VIPOnly" not in json.dumps(s)
        assert engine.eligible_categories() == {"A": 1}
    destroy_ctfd(app)


# 2. Solve bonus rank = real position among eligible solvers


def test_bonus_rank_is_real_position_when_enabled_late():
    app = make_app(lead_in_seconds=0)
    with app.app_context():
        (cid,) = gen_category(db, "A", n=1)
        p1, p2, p3 = _players(app, 3)
        save_settings({"solve_bonuses": [0, 0, 0], "wave_seconds": 3600})
        engine.run_action("start")
        for client in (p1, p2):
            assert attempt(client, cid).get_json()["data"]["status"] == "correct"
        # Ranks are recorded even with all-zero bonuses
        assert sorted(r.rank for r in SpeedrunSolveBonus.query.all()) == [1, 2]
        save_settings({"solve_bonuses": [500, 300, 100]})
        assert attempt(p3, cid).get_json()["data"]["status"] == "correct"
        awards = [(a.user_id, a.name, a.value) for a in Awards.query.all()]
        assert awards == [(_uid("p3"), "3rd solve: A-0", 100)]
    destroy_ctfd(app)


def test_solves_before_speedrun_mode_keep_their_positions():
    app = make_app(game_mode="jeopardy", lead_in_seconds=0)
    with app.app_context():
        (cid,) = gen_category(db, "A", n=1)
        p1, p2 = _players(app, 2)
        save_settings({"solve_bonuses": [500, 300, 100], "wave_seconds": 3600})
        assert attempt(p1, cid).get_json()["data"]["status"] == "correct"
        assert SpeedrunSolveBonus.query.count() == 0  # jeopardy: nothing
        set_config("game_mode", "speedrun")
        engine.run_action("start")
        assert attempt(p2, cid).get_json()["data"]["status"] == "correct"
        awards = [(a.user_id, a.name, a.value) for a in Awards.query.all()]
        assert awards == [(_uid("p2"), "2nd solve: A-0", 300)]
    destroy_ctfd(app)


def test_bonus_retries_on_deadlock():
    app = make_app(lead_in_seconds=0)
    with app.app_context():
        (cid,) = gen_category(db, "A", n=1)
        register_user(app, name="p1", email="p1@examplectf.com")
        save_settings({"solve_bonuses": [50, 0, 0]})
        engine.run_action("start")
        gen_solve(db, user_id=_uid("p1"), challenge_id=cid)
        challenge = Challenges.query.get(cid)
        user = Users.query.get(_uid("p1"))

        real_commit = db.session.commit
        calls = {"n": 0}

        def flaky_commit():
            calls["n"] += 1
            if calls["n"] <= 2:
                raise OperationalError(
                    "INSERT ...", {}, Exception(1213, "Deadlock found")
                )
            return real_commit()

        with patch.object(db.session, "commit", side_effect=flaky_commit):
            row = award_solve_bonus(challenge, user)
        assert row is not None and row.rank == 1
        assert calls["n"] == 3
        assert [(a.user_id, a.value) for a in Awards.query.all()] == [(user.id, 50)]
    destroy_ctfd(app)


# 3. Solutions are gated like the other challenge endpoints


def test_solution_endpoint_gated():
    app = make_app(lead_in_seconds=0)
    with app.app_context():
        gen_category(db, "A", n=1)
        (bid,) = gen_category(db, "B", n=1)
        sol_id = gen_solution(db, challenge_id=bid, state="visible").id
        register_user(app)
        client = login_as_user(app)
        admin = login_as_user(app, "admin")
        assert client.get(f"/api/v1/solutions/{sol_id}").status_code == 404
        r = client.post("/api/v1/unlocks", json={"target": sol_id, "type": "solutions"})
        assert r.status_code == 404
        assert admin.get(f"/api/v1/solutions/{sol_id}").status_code == 200

        admin_action(admin, "force", {"category": "B"})
        admin_action(admin, "start")
        assert client.get(f"/api/v1/solutions/{sol_id}").status_code == 200
    destroy_ctfd(app)


# 4. Plugin-only assistants cannot drive the speedrun


def test_assistant_needs_config_permission():
    app = make_app(game_mode="jeopardy")
    with app.app_context():
        gen_category(db, "A", n=1)
        set_config("start", 1)
        set_config("end", 9999999999)
        for name, perms in (("plug", '["plugins"]'), ("conf", '["config"]')):
            u = gen_user(
                db, name=name, email=f"{name}@examplectf.com", type="assistant"
            )
            u.assistant_permissions = perms
        db.session.commit()

        plug = login_as_user(app, "plug")
        assert plug.get("/admin/event").status_code in (302, 403)
        assert plug.get("/api/v1/speedrun/admin/settings").status_code == 403
        r = plug.post("/api/v1/speedrun/admin/game_mode", json={"mode": "speedrun"})
        assert r.status_code == 403
        assert admin_action(plug, "start").status_code == 403
        assert get_config("game_mode") == "jeopardy"
        assert get_config("start") == 1 and get_config("end") == 9999999999

        conf = login_as_user(app, "conf")
        assert conf.get("/admin/event").status_code == 200
        r = conf.post("/api/v1/speedrun/admin/game_mode", json={"mode": "speedrun"})
        assert r.status_code == 200
        assert get_config("game_mode") == "speedrun"
    destroy_ctfd(app)


# 5. Scheduling needs an eligible category


def test_schedule_without_categories_refused():
    app = make_app(lead_in_seconds=0)
    with app.app_context():
        client = login_as_user(app, "admin")
        start = engine.to_ms(datetime.datetime.utcnow() + datetime.timedelta(hours=1))
        r = admin_action(client, "schedule", {"start_at": start})
        assert r.status_code == 400
        assert "No eligible categories" in r.get_json()["errors"][0]
        assert state(client)["status"] == "idle"
    destroy_ctfd(app)


# 6. Bad start_at values are a 400, never a 500


def test_schedule_rejects_out_of_range_start_at():
    app = make_app()
    with app.app_context():
        gen_category(db, "A", n=1)
        app.config["PROPAGATE_EXCEPTIONS"] = False
        client = login_as_user(app, "admin")
        for bad in ("9" * 30, 10**30, 1e300, "1e999", "NaN", -(10**20)):
            r = admin_action(client, "schedule", {"start_at": bad})
            assert r.status_code == 400, bad
        with client.session_transaction() as sess:
            nonce = sess.get("nonce")
        for raw in ('{"start_at": NaN}', '{"start_at": Infinity}'):
            r = client.post(
                "/api/v1/speedrun/admin/schedule",
                data=raw,
                content_type="application/json",
                headers={"CSRF-Token": nonce},
            )
            assert r.status_code == 400, raw
        far = engine.to_ms(datetime.datetime.utcnow() + datetime.timedelta(days=400))
        assert admin_action(client, "schedule", {"start_at": far}).status_code == 400
        assert state(client)["status"] == "idle"
    destroy_ctfd(app)


# 9. game_mode only changes through the Event rules; no half-applied PATCH


def test_configs_api_refuses_game_mode():
    app = make_app()
    with app.app_context():
        gen_category(db, "A", n=1)
        set_config("start", 1)
        engine.run_action("start")
        admin = login_as_user(app, "admin")
        r = admin.patch("/api/v1/configs", json={"game_mode": "jeopardy"})
        assert r.status_code == 400
        r = admin.patch("/api/v1/configs", json={"ctf_name": "x", "game_mode": "j"})
        assert r.status_code == 400
        assert get_config("ctf_name") != "x"  # nothing half-applied
        r = admin.patch("/api/v1/configs/game_mode", json={"value": "jeopardy"})
        assert r.status_code == 400
        r = admin.post("/api/v1/configs", json={"key": "game_mode", "value": "x"})
        assert r.status_code == 400
        r = admin.delete("/api/v1/configs/game_mode", json="")
        assert r.status_code == 400
        assert get_config("game_mode") == "speedrun"
        assert engine.snapshot(run_advance=False).status == "running"
    destroy_ctfd(app)


def test_settings_patch_validates_before_switching_game_mode():
    app = make_app(game_mode="jeopardy")
    with app.app_context():
        set_config("start", 1)
        set_config("end", 9999999999)
        admin = login_as_user(app, "admin")
        r = admin.patch(
            "/api/v1/speedrun/admin/settings",
            json={"game_mode": "speedrun", "wave_seconds": 0},
        )
        assert r.status_code == 400
        assert get_config("game_mode") == "jeopardy"
        assert get_config("start") == 1 and get_config("end") == 9999999999
        assert get_settings()["wave_seconds"] == 100

        r = admin.patch(
            "/api/v1/speedrun/admin/settings",
            json={"game_mode": "speedrun", "wave_seconds": 50},
        )
        assert r.status_code == 200
        assert get_config("game_mode") == "speedrun"
        assert get_config("start") is None
        assert get_settings()["wave_seconds"] == 50
    destroy_ctfd(app)
