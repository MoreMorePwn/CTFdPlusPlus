"""Speedrun timeline engine, admin controls and the state/admin APIs."""

import json

from CTFd.models import Solves, db
from CTFd.plugins.speedrun import engine
from CTFd.plugins.speedrun.settings import get_settings
from CTFd.utils import get_config
from tests.helpers import destroy_ctfd, gen_solve, login_as_user, register_user
from tests.speedrun.helpers import (
    admin_action,
    at,
    clock,
    gen_category,
    make_app,
    move,
    ms,
    state,
)


def test_full_timeline_exact_boundaries_with_late_advance():
    """lead-in -> wave1 -> rest1 (spin at rest start) -> wave2 -> ended, with the
    boundaries pinned to the schedule even when nothing was asked in between."""
    app = make_app(lead_in_seconds=60, wave_seconds=100, rest_seconds=30)
    with app.app_context(), clock() as frozen:
        gen_category(app.db, "Crypto")
        gen_category(app.db, "Web")
        admin = login_as_user(app, "admin")

        r = admin_action(admin, "start")
        assert r.status_code == 200
        s = r.get_json()["data"]
        assert s["status"] == "running" and s["phase"] == "lead_in"
        assert s["phase_started_at"] == ms(0)
        assert s["phase_ends_at"] == ms(60)
        assert s["start_at"] == ms(60) and s["lead_in_at"] == ms(0)
        assert s["wave"] == {"index": 1, "total": 2, "category": None}
        first = s["upcoming_category"]
        assert first in ("Crypto", "Web")
        assert s["spin"]["started_at"] == ms(0)
        assert s["spin"]["category"] == first
        assert sorted(s["spin"]["candidates"]) == ["Crypto", "Web"]
        second = "Web" if first == "Crypto" else "Crypto"

        # Just before the boundary: still lead-in. Exactly on it: wave 1.
        frozen.move_to(at(59.999))
        assert state(admin)["phase"] == "lead_in"
        move(frozen, 60)
        s = state(admin)
        assert s["phase"] == "wave"
        assert s["wave"] == {"index": 1, "total": 2, "category": first}
        assert s["phase_started_at"] == ms(60) and s["phase_ends_at"] == ms(160)
        assert s["played"] == [first]
        assert s["upcoming_category"] is None and s["spin"] is None

        # Nobody asks for 2 boundaries: wave 1 end (160) and rest end (190).
        # The first read at 250 lands in wave 2 with exact timestamps.
        move(frozen, 250)
        s = state(admin)
        assert s["phase"] == "wave"
        assert s["wave"] == {"index": 2, "total": 2, "category": second}
        assert s["phase_started_at"] == ms(190)
        assert s["phase_ends_at"] == ms(290)
        assert s["played"] == [first, second]

        # Skip straight past the end
        move(frozen, 10_000)
        s = state(admin)
        assert s["status"] == "ended" and s["phase"] == "ended"
        assert s["phase_started_at"] == ms(290)
        assert s["phase_ends_at"] is None
        assert s["wave"] == {"index": 2, "total": 2, "category": None}
    destroy_ctfd(app)


def test_rest_spin_happens_at_rest_start():
    app = make_app(lead_in_seconds=0, wave_seconds=100, rest_seconds=30)
    with app.app_context(), clock() as frozen:
        for c in ("A", "B", "C"):
            gen_category(app.db, c, n=1)
        admin = login_as_user(app, "admin")
        admin_action(admin, "force", {"category": "B"})
        s = admin_action(admin, "start").get_json()["data"]
        # lead-in of 0s: wave 1 opens immediately with the forced category
        assert s["phase"] == "wave" and s["wave"]["category"] == "B"
        assert s["phase_started_at"] == ms(0)

        move(frozen, 115)  # rest 1 started at 100; first read now
        s = state(admin)
        assert s["phase"] == "rest"
        assert s["wave"]["index"] == 1
        assert s["phase_started_at"] == ms(100) and s["phase_ends_at"] == ms(130)
        assert s["spin"]["started_at"] == ms(100)
        assert s["upcoming_category"] in ("A", "C")
        assert s["spin"]["category"] == s["upcoming_category"]
        assert sorted(s["spin"]["candidates"]) == ["A", "C"]
        # The pick is stored once: re-reading never re-rolls it
        for _ in range(5):
            assert state(admin)["upcoming_category"] == s["upcoming_category"]
    destroy_ctfd(app)


def test_each_category_once_and_ends_when_pool_exhausted():
    app = make_app(lead_in_seconds=0, wave_seconds=10, rest_seconds=5)
    with app.app_context(), clock() as frozen:
        cats = ["A", "B", "C", "D"]
        for c in cats:
            gen_category(app.db, c, n=1)
        # A category with only hidden challenges is never drawn
        from tests.helpers import gen_challenge

        gen_challenge(app.db, name="hidden", category="Hidden", state="hidden")
        admin = login_as_user(app, "admin")
        admin_action(admin, "start")
        move(frozen, 1000)
        s = state(admin)
        assert s["status"] == "ended"
        assert sorted(s["played"]) == cats
        assert len(set(s["played"])) == 4
        assert s["wave"]["index"] == 4
        # 4 waves of 10s + 3 rests of 5s: no rest after the last wave
        assert s["phase_started_at"] == ms(55)
    destroy_ctfd(app)


def test_excluded_categories_and_categories_added_mid_run():
    app = make_app(lead_in_seconds=0, wave_seconds=10, rest_seconds=5)
    with app.app_context(), clock() as frozen:
        gen_category(app.db, "A", n=1)
        gen_category(app.db, "B", n=1)
        gen_category(app.db, "Skip", n=1)
        admin = login_as_user(app, "admin")
        r = admin.patch(
            "/api/v1/speedrun/admin/settings", json={"excluded_categories": ["Skip"]}
        )
        assert r.status_code == 200
        admin_action(admin, "force", {"category": "A"})
        admin_action(admin, "start")
        move(frozen, 3)
        # A new category appearing during wave 1 joins the pool
        gen_category(app.db, "Late", n=1)
        move(frozen, 1000)
        s = state(admin)
        assert s["status"] == "ended"
        assert s["played"][0] == "A"
        assert sorted(s["played"]) == ["A", "B", "Late"]
    destroy_ctfd(app)


def test_per_category_override_lengths():
    app = make_app(
        lead_in_seconds=10,
        wave_seconds=100,
        rest_seconds=30,
        overrides={"Long": {"wave_seconds": 500, "rest_seconds": 7}},
    )
    with app.app_context(), clock() as frozen:
        gen_category(app.db, "Long", n=1)
        gen_category(app.db, "Short", n=1)
        admin = login_as_user(app, "admin")
        admin_action(admin, "force", {"category": "Long"})
        admin_action(admin, "start")
        move(frozen, 11)
        s = state(admin)
        assert s["wave"]["category"] == "Long"
        assert s["phase_ends_at"] == ms(510)
        move(frozen, 511)
        s = state(admin)
        # The rest after Long uses Long's rest override
        assert s["phase"] == "rest" and s["phase_ends_at"] == ms(517)
        move(frozen, 517)
        s = state(admin)
        assert s["wave"]["category"] == "Short"
        # Short uses the global wave length
        assert s["phase_started_at"] == ms(517) and s["phase_ends_at"] == ms(617)
    destroy_ctfd(app)


def test_pause_resume_shifts_phase():
    app = make_app(lead_in_seconds=10, wave_seconds=100, rest_seconds=30)
    with app.app_context(), clock() as frozen:
        gen_category(app.db, "A", n=1)
        gen_category(app.db, "B", n=1)
        admin = login_as_user(app, "admin")
        admin_action(admin, "start")
        move(frozen, 30)  # 20s into wave 1 (10..110)
        s = admin_action(admin, "pause").get_json()["data"]
        assert s["status"] == "paused" and s["phase"] == "wave"
        assert s["paused_at"] == ms(30)
        assert admin_action(admin, "pause").status_code == 400

        # Way past the original end: nothing advances while paused
        move(frozen, 500)
        s = state(admin)
        assert s["status"] == "paused" and s["phase"] == "wave"
        assert s["phase_ends_at"] == ms(110)
        assert s["next_hint_at"] is None

        s = admin_action(admin, "resume").get_json()["data"]
        assert s["status"] == "running" and s["paused_at"] is None
        assert s["phase_started_at"] == ms(480)  # 10 + 470 paused
        assert s["phase_ends_at"] == ms(580)
        assert admin_action(admin, "resume").status_code == 400

        move(frozen, 580)
        assert state(admin)["phase"] == "rest"
    destroy_ctfd(app)


def test_pause_during_lead_in_shifts_start():
    app = make_app(lead_in_seconds=60)
    with app.app_context(), clock() as frozen:
        gen_category(app.db, "A", n=1)
        admin = login_as_user(app, "admin")
        admin_action(admin, "start")
        move(frozen, 10)
        admin_action(admin, "pause")
        move(frozen, 40)
        s = admin_action(admin, "resume").get_json()["data"]
        assert s["phase"] == "lead_in"
        assert s["phase_ends_at"] == ms(90) and s["start_at"] == ms(90)
    destroy_ctfd(app)


def test_extend_current_phase():
    app = make_app(lead_in_seconds=10, wave_seconds=100, rest_seconds=30)
    with app.app_context(), clock() as frozen:
        gen_category(app.db, "A", n=1)
        gen_category(app.db, "B", n=1)
        admin = login_as_user(app, "admin")
        s = admin_action(admin, "start").get_json()["data"]
        s = admin_action(admin, "extend", {"seconds": 5}).get_json()["data"]
        assert s["phase_ends_at"] == ms(15) and s["start_at"] == ms(15)
        move(frozen, 20)
        s = admin_action(admin, "extend", {"seconds": 50}).get_json()["data"]
        assert s["phase"] == "wave"
        assert s["phase_started_at"] == ms(15) and s["phase_ends_at"] == ms(165)
        assert admin_action(admin, "extend", {"seconds": 0}).status_code == 400
        assert admin_action(admin, "extend", {"seconds": "x"}).status_code == 400
        move(frozen, 164)
        assert state(admin)["phase"] == "wave"
        move(frozen, 165)
        assert state(admin)["phase"] == "rest"
    destroy_ctfd(app)


def test_long_rest_draws_draw_seconds_before_the_wave():
    """A rest longer than draw_seconds keeps the next category secret until
    draw_seconds before its wave; pause and extend move the draw with the rest."""
    app = make_app(
        lead_in_seconds=0, wave_seconds=100, rest_seconds=600, draw_seconds=120
    )
    with app.app_context(), clock() as frozen:
        for c in ("A", "B", "C"):
            gen_category(app.db, c, n=1)
        admin = login_as_user(app, "admin")
        admin_action(admin, "start")

        move(frozen, 100)  # rest 1: 100 -> 700, draw at 580
        s = state(admin)
        assert s["phase"] == "rest" and s["phase_ends_at"] == ms(700)
        assert s["upcoming_category"] is None and s["spin"] is None
        assert s["draw_at"] == ms(580)

        admin_action(admin, "pause")
        move(frozen, 200)
        s = admin_action(admin, "resume").get_json()["data"]  # 100 s paused
        assert s["phase_ends_at"] == ms(800) and s["draw_at"] == ms(680)
        admin_action(admin, "extend", {"seconds": 20})
        assert state(admin)["draw_at"] == ms(700)

        move(frozen, 699)
        assert state(admin)["upcoming_category"] is None
        move(frozen, 750)  # read late: the draw is still dated at 700
        s = state(admin)
        assert s["spin"]["started_at"] == ms(700) and s["draw_at"] is None
        assert s["upcoming_category"] in ("B", "C")
        assert s["spin"]["category"] == s["upcoming_category"]

        move(frozen, 820)
        s = state(admin)
        assert s["phase"] == "wave" and s["wave"]["index"] == 2
        assert s["phase_started_at"] == ms(820)
    destroy_ctfd(app)


def test_short_rest_or_late_read_still_draws_once():
    """A rest no longer than draw_seconds draws at its start; a long rest read only
    after it ended still draws (at the scheduled time) and opens the wave."""
    app = make_app(
        lead_in_seconds=0, wave_seconds=100, rest_seconds=300, draw_seconds=120
    )
    with app.app_context(), clock() as frozen:
        for c in ("A", "B", "C"):
            gen_category(app.db, c, n=1)
        admin = login_as_user(app, "admin")
        admin_action(admin, "start")
        first = state(admin)["wave"]["category"]
        move(frozen, 450)  # rest 100 -> 400 (draw 280) passed unread: wave 2 open
        s = state(admin)
        assert s["phase"] == "wave" and s["wave"]["index"] == 2
        assert s["wave"]["category"] not in (None, first)
        assert s["phase_started_at"] == ms(400)

        r = admin.patch("/api/v1/speedrun/admin/settings", json={"draw_seconds": 900})
        assert r.status_code == 200, r.get_json()
        move(frozen, 500)  # rest 2 (500 -> 800) is shorter than 900 s: drawn at once
        s = state(admin)
        assert s["phase"] == "rest" and s["spin"]["started_at"] == ms(500)
        assert s["draw_at"] is None
    destroy_ctfd(app)


def test_pass_and_force_before_the_draw():
    """Before a rest's draw, pass skips to the draw (the wave then opens
    draw_seconds later) and force sets the category the draw will land on."""
    app = make_app(
        lead_in_seconds=0, wave_seconds=100, rest_seconds=600, draw_seconds=120
    )
    with app.app_context(), clock() as frozen:
        for c in ("A", "B", "C", "D"):
            gen_category(app.db, c, n=1)
        admin = login_as_user(app, "admin")
        admin_action(admin, "force", {"category": "A"})
        admin_action(admin, "start")

        move(frozen, 150)  # rest 1, draw at 580
        s = admin_action(admin, "force", {"category": "C"}).get_json()["data"]
        assert s["forced_next"] == "C" and s["upcoming_category"] is None
        s = admin_action(admin, "pass").get_json()["data"]
        assert s["phase"] == "rest" and s["upcoming_category"] == "C"
        assert s["spin"]["started_at"] == ms(150) and s["phase_ends_at"] == ms(270)
        s = admin_action(admin, "pass").get_json()["data"]  # again: the wave opens now
        assert s["phase"] == "wave" and s["wave"]["category"] == "C"

        move(frozen, 260)  # wave 2 ended at 250; rest 2: 250 -> 850, draw at 730
        s = admin_action(admin, "pause").get_json()["data"]
        s = admin_action(admin, "pass").get_json()["data"]  # paused: resumes first
        assert s["status"] == "running" and s["spin"]["started_at"] == ms(260)
        assert s["phase_ends_at"] == ms(380)
    destroy_ctfd(app)


def test_pass_ends_phase_now():
    app = make_app(lead_in_seconds=60, wave_seconds=100, rest_seconds=30)
    with app.app_context(), clock() as frozen:
        gen_category(app.db, "A", n=1)
        gen_category(app.db, "B", n=1)
        admin = login_as_user(app, "admin")
        assert admin_action(admin, "pass").status_code == 400  # idle

        admin_action(admin, "start")
        move(frozen, 5)
        s = admin_action(admin, "pass").get_json()["data"]
        assert s["phase"] == "wave"
        assert s["phase_started_at"] == ms(5) and s["phase_ends_at"] == ms(105)
        assert s["start_at"] == ms(5)

        move(frozen, 20)
        s = admin_action(admin, "pass").get_json()["data"]
        assert s["phase"] == "rest"
        assert s["phase_started_at"] == ms(20)
        assert s["spin"]["started_at"] == ms(20)

        # pass while paused resumes and moves on
        admin_action(admin, "pause")
        move(frozen, 30)
        s = admin_action(admin, "pass").get_json()["data"]
        assert s["status"] == "running" and s["phase"] == "wave"
        assert s["wave"]["index"] == 2 and s["phase_started_at"] == ms(30)

        s = admin_action(admin, "pass").get_json()["data"]
        assert s["status"] == "ended"
        assert admin_action(admin, "pass").status_code == 400
    destroy_ctfd(app)


def test_pass_while_scheduled_starts_lead_in_now():
    app = make_app(lead_in_seconds=60)
    with app.app_context(), clock() as frozen:
        gen_category(app.db, "A", n=1)
        admin = login_as_user(app, "admin")
        admin_action(admin, "schedule", {"start_at": ms(3600)})
        move(frozen, 100)
        s = admin_action(admin, "pass").get_json()["data"]
        assert s["phase"] == "lead_in"
        assert s["phase_started_at"] == ms(100) and s["start_at"] == ms(160)
    destroy_ctfd(app)


def test_force_next_category():
    app = make_app(lead_in_seconds=60, wave_seconds=100, rest_seconds=30)
    with app.app_context(), clock() as frozen:
        for c in ("A", "B", "C", "D"):
            gen_category(app.db, c, n=1)
        admin = login_as_user(app, "admin")

        # Forced before the start: used by the lead-in spin
        s = admin_action(admin, "force", {"category": "C"}).get_json()["data"]
        assert s["forced_next"] == "C"
        s = admin_action(admin, "start").get_json()["data"]
        assert s["upcoming_category"] == "C" and s["spin"]["category"] == "C"
        assert s["forced_next"] is None

        # Upcoming already revealed in the lead-in: replaced with a new spin
        move(frozen, 20)
        s = admin_action(admin, "force", {"category": "A"}).get_json()["data"]
        assert s["upcoming_category"] == "A"
        assert s["spin"] == {
            "started_at": ms(20),
            "duration_ms": get_settings()["spin_duration_ms"],
            "category": "A",
            "candidates": ["A", "B", "C", "D"],
        }

        move(frozen, 60)
        assert state(admin)["wave"]["category"] == "A"

        # Forced during a wave: applied at the next rest spin
        s = admin_action(admin, "force", {"category": "D"}).get_json()["data"]
        assert s["forced_next"] == "D" and s["upcoming_category"] is None
        move(frozen, 165)
        s = state(admin)
        assert s["phase"] == "rest"
        assert s["upcoming_category"] == "D"
        assert s["spin"]["started_at"] == ms(160)
        assert sorted(s["spin"]["candidates"]) == ["B", "C", "D"]

        # Already played / unknown / excluded categories are refused
        for bad in ("A", "Nope", ""):
            r = admin_action(admin, "force", {"category": bad})
            assert r.status_code == 400
            assert r.get_json()["success"] is False
            assert r.get_json()["errors"]
    destroy_ctfd(app)


def test_reset_back_to_idle_keeps_solves():
    app = make_app(lead_in_seconds=0)
    with app.app_context(), clock() as frozen:
        ids = gen_category(app.db, "A", n=1)
        register_user(app)
        gen_solve(app.db, user_id=2, challenge_id=ids[0])
        admin = login_as_user(app, "admin")
        admin_action(admin, "start")
        move(frozen, 10)
        s = admin_action(admin, "reset").get_json()["data"]
        assert s["status"] == "idle" and s["phase"] is None
        assert s["played"] == [] and s["start_at"] is None
        assert s["phase_started_at"] is None and s["upcoming_category"] is None
        assert Solves.query.count() == 1
        # A new run can start again after a reset
        s = admin_action(admin, "start").get_json()["data"]
        assert s["status"] == "running"
    destroy_ctfd(app)


def test_schedule():
    app = make_app(lead_in_seconds=60, wave_seconds=100)
    with app.app_context(), clock() as frozen:
        gen_category(app.db, "A", n=1)
        admin = login_as_user(app, "admin")
        assert admin_action(admin, "schedule", {"start_at": ms(-5)}).status_code == 400
        assert admin_action(admin, "schedule", {"start_at": "nope"}).status_code == 400
        assert admin_action(admin, "schedule", {}).status_code == 400

        s = admin_action(
            admin, "schedule", {"start_at": "2026-01-01T13:00:00Z"}
        ).get_json()["data"]
        assert s["status"] == "scheduled" and s["phase"] is None
        assert s["start_at"] == ms(3600) and s["lead_in_at"] == ms(3540)
        assert s["upcoming_category"] is None and s["spin"] is None

        # Re-schedule with an offset timestamp (14:30+01:00 == 13:30Z)
        s = admin_action(
            admin, "schedule", {"start_at": "2026-01-01T14:30:00+01:00"}
        ).get_json()["data"]
        assert s["start_at"] == ms(5400)

        move(frozen, 5339)
        assert state(admin)["status"] == "scheduled"
        # First read well after T-L: lead-in started exactly at T-L
        move(frozen, 5350)
        s = state(admin)
        assert s["phase"] == "lead_in"
        assert s["phase_started_at"] == ms(5340) and s["phase_ends_at"] == ms(5400)
        assert s["spin"]["started_at"] == ms(5340)

        r = admin_action(admin, "schedule", {"start_at": ms(9000)})
        assert r.status_code == 400  # running: reset first
    destroy_ctfd(app)


def test_schedule_inside_lead_in_window_starts_now():
    app = make_app(lead_in_seconds=60)
    with app.app_context(), clock():
        gen_category(app.db, "A", n=1)
        admin = login_as_user(app, "admin")
        s = admin_action(admin, "schedule", {"start_at": ms(20)}).get_json()["data"]
        assert s["phase"] == "lead_in"
        assert s["phase_started_at"] == ms(0) and s["phase_ends_at"] == ms(20)
    destroy_ctfd(app)


def test_start_without_categories_is_refused():
    app = make_app()
    with app.app_context(), clock():
        admin = login_as_user(app, "admin")
        r = admin_action(admin, "start")
        assert r.status_code == 400
        assert r.get_json()["success"] is False
        assert state(admin)["status"] == "idle"
    destroy_ctfd(app)


def test_state_api_shape_and_no_leaks():
    app = make_app(lead_in_seconds=60, wave_seconds=100, rest_seconds=30)
    with app.app_context(), clock() as frozen:
        for c in ("Alpha", "Bravo", "Charlie"):
            gen_category(app.db, c, n=1)
        register_user(app)
        user = login_as_user(app)
        anon = app.test_client()

        s = state(anon)
        assert set(s) == {
            "enabled",
            "server_now",
            "status",
            "phase",
            "start_at",
            "lead_in_at",
            "phase_started_at",
            "phase_ends_at",
            "paused_at",
            "wave",
            "upcoming_category",
            "played",
            "spin",
            "next_hint_at",
            "draw_at",
            "hints_released",
            "latest_hint",
            "solve_bonuses",
            "version",
        }
        assert s["enabled"] is True and s["status"] == "idle"
        assert s["server_now"] == ms(0)
        assert s["wave"] == {"index": 0, "total": 3, "category": None}
        for name in ("Alpha", "Bravo", "Charlie"):
            assert name not in json.dumps(s)

        admin = login_as_user(app, "admin")
        admin_action(admin, "force", {"category": "Bravo"})
        admin_action(admin, "start")
        s = state(user)
        assert s["upcoming_category"] == "Bravo"
        assert "remaining" not in s and "settings" not in s and "forced_next" not in s

        # During a wave only the current category is named
        move(frozen, 70)
        s = state(user)
        dumped = json.dumps(s)
        assert s["wave"]["category"] == "Bravo"
        assert "Alpha" not in dumped and "Charlie" not in dumped
        v1 = s["version"]

        # Rest: the revealed upcoming + wheel candidates, nothing else
        move(frozen, 165)
        s = state(user)
        assert s["version"] > v1
        assert s["upcoming_category"] in ("Alpha", "Charlie")
        assert sorted(s["spin"]["candidates"]) == ["Alpha", "Charlie"]
        assert s["played"] == ["Bravo"]

        # Admins get the extras on the same endpoint
        s = state(admin)
        assert sorted(s["remaining"]) == ["Alpha", "Charlie"]
        assert s["settings"]["wave_seconds"] == 100
    destroy_ctfd(app)


def test_state_api_disabled_in_jeopardy():
    app = make_app(game_mode=None)
    with app.app_context():
        assert get_config("game_mode") == "jeopardy"  # setup default
        s = state(app.test_client())
        assert s["enabled"] is False and s["status"] == "idle"
    destroy_ctfd(app)


def test_admin_api_requires_admin_and_csrf():
    app = make_app()
    with app.app_context(), clock():
        gen_category(app.db, "A", n=1)
        register_user(app)
        user = login_as_user(app)
        anon = app.test_client()

        for client in (user, anon):
            assert client.get("/api/v1/speedrun/admin/settings").status_code == 403
            assert client.get("/api/v1/speedrun/admin/state").status_code == 403
            assert (
                client.patch(
                    "/api/v1/speedrun/admin/settings", json={"wave_seconds": 5}
                ).status_code
                == 403
            )
            for action in ("start", "reset", "pass", "game_mode"):
                assert admin_action(client, action).status_code == 403
        assert state(user)["status"] == "idle"
        assert get_settings()["wave_seconds"] == 100

        admin = login_as_user(app, "admin")
        # No CSRF-Token header -> rejected
        r = admin.post(
            "/api/v1/speedrun/admin/start",
            data=json.dumps({}),
            content_type="application/json",
        )
        assert r.status_code == 403
        r = admin.post("/api/v1/speedrun/admin/start")
        assert r.status_code == 403
        assert state(admin)["status"] == "idle"

        assert admin_action(admin, "start").status_code == 200
        assert admin_action(admin, "start").status_code == 400
        assert admin_action(admin, "bogus").status_code == 404
        r = admin.get("/api/v1/speedrun/admin/state")
        assert r.status_code == 200 and "remaining" in r.get_json()["data"]
    destroy_ctfd(app)


def test_admin_settings_api():
    app = make_app()
    with app.app_context():
        gen_category(app.db, "A", n=2)
        from tests.helpers import gen_challenge

        gen_challenge(app.db, name="h", category="B", state="hidden")
        admin = login_as_user(app, "admin")
        data = admin.get("/api/v1/speedrun/admin/settings").get_json()["data"]
        assert data["game_mode"] == "speedrun"
        assert data["settings"]["lead_in_seconds"] == 60
        assert data["categories"] == [
            {
                "name": "A",
                "visible_challenges": 2,
                "total_challenges": 2,
                "excluded": False,
            },
            {
                "name": "B",
                "visible_challenges": 0,
                "total_challenges": 1,
                "excluded": False,
            },
        ]

        r = admin.patch(
            "/api/v1/speedrun/admin/settings",
            json={
                "hint_marks": [1200, 600],
                "overrides": {"A": {"wave_seconds": 60, "rest_seconds": None}},
                "disable_fast_solve_detector": False,
            },
        )
        assert r.status_code == 200
        settings = r.get_json()["data"]["settings"]
        assert settings["hint_marks"] == [600, 1200]
        assert settings["overrides"] == {
            "A": {"wave_seconds": 60, "rest_seconds": None}
        }
        assert settings["disable_fast_solve_detector"] is False
        assert settings["wave_seconds"] == 100  # untouched

        for bad in (
            {"wave_seconds": 0},
            {"rest_seconds": -1},
            {"hint_marks": ["x"]},
            {"overrides": []},
            {"unknown": 1},
            {"excluded_categories": "A"},
        ):
            r = admin.patch("/api/v1/speedrun/admin/settings", json=bad)
            assert r.status_code == 400, bad
            assert r.get_json()["success"] is False

        r = admin.patch(
            "/api/v1/speedrun/admin/settings", json={"game_mode": "jeopardy"}
        )
        assert r.status_code == 200 and r.get_json()["data"]["game_mode"] == "jeopardy"
        r = admin_action(admin, "game_mode", {"mode": "speedrun"})
        assert r.status_code == 200 and r.get_json()["data"]["game_mode"] == "speedrun"
        assert admin_action(admin, "game_mode", {"mode": "x"}).status_code == 400
        assert get_config("game_mode") == "speedrun"
    destroy_ctfd(app)


def test_admin_page_and_menu():
    app = make_app()
    with app.app_context():
        register_user(app)
        user = login_as_user(app)
        for path in ("/admin/event", "/admin/speedrun"):
            r = user.get(path)
            assert r.status_code in (302, 403)
        admin = login_as_user(app, "admin")
        r = admin.get("/admin/event")
        assert r.status_code == 200
        page = r.get_data(as_text=True)
        # Only the active format's section is rendered; the shared freeze always is.
        assert 'id="sra-live-title"' in page and 'id="sra-jeop"' not in page
        assert 'id="sra-freeze"' in page
        # Sidebar link "Event" replaces the old plugin menu entry.
        assert 'href="/admin/event"' in page
        assert not any(m.route == "/admin/speedrun" for m in app.admin_plugin_menu_bar)
        r = admin.get("/admin/speedrun")
        assert r.status_code == 302 and r.headers["Location"].endswith("/admin/event")
        # Config: Time and Pause tabs point to the Event page; no plugin Config tab.
        r = admin.get("/admin/config")
        assert r.status_code == 200
        config = r.get_data(as_text=True)
        assert 'name="game_mode"' not in config
        assert 'id="start-datetime"' not in config and 'id="paused"' not in config
        assert "Open Event settings" in config
        assert any(
            url.split("?")[0] == "/plugins/speedrun/assets/speedrun.js"
            for url in app.plugin_scripts
        )

        admin_action(admin, "game_mode", {"mode": "jeopardy"})
        page = admin.get("/admin/event").get_data(as_text=True)
        assert 'id="sra-jeop"' in page and 'id="sra-live-title"' not in page
        assert 'id="sra-freeze"' in page
    destroy_ctfd(app)


def test_game_mode_switch_rules():
    """To speedrun: the jeopardy start/end/pause are cleared. To jeopardy while a
    speedrun is scheduled/running/paused: refused unless reset is requested."""
    from CTFd.utils import set_config

    app = make_app(game_mode="jeopardy")
    with app.app_context(), clock():
        gen_category(app.db, "A", n=1)
        admin = login_as_user(app, "admin")
        set_config("start", "1700000000")
        set_config("end", "1800000000")
        set_config("paused", True)
        set_config("freeze", "1750000000")

        r = admin_action(admin, "game_mode", {"mode": "speedrun"})
        assert r.status_code == 200
        assert sorted(r.get_json()["data"]["cleared"]) == ["end", "paused", "start"]
        assert not get_config("start") and not get_config("end")
        assert not get_config("paused")
        assert int(get_config("freeze")) == 1750000000  # shared, kept

        assert admin_action(admin, "start").status_code == 200
        r = admin_action(admin, "game_mode", {"mode": "jeopardy"})
        assert r.status_code == 400
        assert get_config("game_mode") == "speedrun"
        r = admin.patch(
            "/api/v1/speedrun/admin/settings", json={"game_mode": "jeopardy"}
        )
        assert r.status_code == 400

        r = admin_action(admin, "game_mode", {"mode": "jeopardy", "reset": True})
        assert r.status_code == 200
        assert get_config("game_mode") == "jeopardy"
        assert r.get_json()["data"]["status"] == "idle"
    destroy_ctfd(app)


def test_assistant_permissions_cover_plugin_endpoints():
    from CTFd.utils.admin_permissions import (
        ADMIN_ENDPOINT_PERMISSIONS,
        API_PATH_PERMISSIONS,
    )

    assert ADMIN_ENDPOINT_PERMISSIONS["speedrun.admin_event"] == {"config"}
    assert ADMIN_ENDPOINT_PERMISSIONS["speedrun.admin_speedrun"]
    assert dict(API_PATH_PERMISSIONS)["/api/v1/speedrun/admin"]
    assert "/api/v1/speedrun/state" not in dict(API_PATH_PERMISSIONS)


def test_version_bumps_and_sse_publish():
    app = make_app(lead_in_seconds=0)
    with app.app_context(), clock() as frozen:
        gen_category(app.db, "A", n=1)
        published = []
        original = app.events_manager.publish

        def capture(data, type=None, **kwargs):
            published.append((type, data))
            return original(data=data, type=type, **kwargs)

        app.events_manager.publish = capture
        v0 = engine.snapshot().version
        engine.run_action("start")
        v1 = engine.snapshot(run_advance=False).version
        assert v1 == v0 + 1
        assert published and published[-1][0] == "speedrun"
        assert published[-1][1]["phase"] == "wave"
        assert "remaining" not in published[-1][1]
        move(frozen, 5000)
        engine.advance()
        assert published[-1][1]["status"] == "ended"
        assert engine.snapshot(run_advance=False).version == v1 + 1
    destroy_ctfd(app)
