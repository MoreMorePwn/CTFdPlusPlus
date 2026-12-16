"""1st/2nd/3rd solve bonuses."""

import datetime

from CTFd.models import Awards, Challenges, Users, db
from CTFd.plugins.speedrun import engine
from CTFd.plugins.speedrun.bonuses import award_solve_bonus, solve_bonus_listener
from CTFd.plugins.speedrun.models import SpeedrunSolveBonus
from CTFd.plugins.speedrun.settings import save_settings
from CTFd.utils.scores import get_standings
from tests.helpers import (
    destroy_ctfd,
    gen_solve,
    gen_team,
    gen_user,
    login_as_user,
    register_user,
)
from tests.speedrun.helpers import admin_action, attempt, gen_category, make_app, state


def _start(app, bonuses, category="A"):
    """Wave open now (real clock) on ``category`` with the given bonuses."""
    save_settings({"solve_bonuses": bonuses, "wave_seconds": 3600})
    engine.run_action("force", {"category": category})
    engine.run_action("start")
    assert engine.snapshot(run_advance=False).current_category == category


def _players(app, n):
    clients = []
    for i in range(1, n + 1):
        register_user(app, name=f"p{i}", email=f"p{i}@examplectf.com")
        clients.append(login_as_user(app, f"p{i}"))
    return clients


def _bonus_awards():
    return {
        (a.user_id, a.team_id, a.name, a.value)
        for a in Awards.query.filter_by(category="Speedrun bonus").all()
    }


def _uid(name):
    return Users.query.filter_by(name=name).first().id


def _scores():
    return {s.name: int(s.score) for s in get_standings()}


def test_top_three_get_bonuses_fourth_nothing_ineligible_skipped():
    app = make_app(lead_in_seconds=0)
    with app.app_context():
        (cid,) = gen_category(db, "A", n=1)
        gen_category(db, "B", n=1)
        hidden = gen_user(
            db, name="ghost", email="ghost@examplectf.com", password="password"
        )
        hidden.hidden = True
        db.session.commit()
        ghost = login_as_user(app, "ghost")
        admin = login_as_user(app, "admin")
        p1, p2, p3, p4 = _players(app, 4)
        _start(app, [50, 30, 10])

        # Hidden and admin solves come first but never take a rank
        for client in (ghost, admin, p1, p2, p3, p4):
            assert attempt(client, cid).get_json()["data"]["status"] == "correct"

        assert _bonus_awards() == {
            (_uid("p1"), None, "1st solve: A-0", 50),
            (_uid("p2"), None, "2nd solve: A-0", 30),
            (_uid("p3"), None, "3rd solve: A-0", 10),
        }
        assert Awards.query.filter_by(user_id=_uid("p4")).count() == 0
        scores = _scores()
        assert scores["p1"] == 150 and scores["p2"] == 130
        assert scores["p3"] == 110 and scores["p4"] == 100
        assert "ghost" not in scores
        # Public scoreboard API shows it too
        r = p4.get("/api/v1/scoreboard").get_json()["data"]
        assert {e["name"]: e["score"] for e in r}["p1"] == 150
        # The public state exposes the configured bonuses for the UI
        assert state(p4)["solve_bonuses"] == [50, 30, 10]
    destroy_ctfd(app)


def test_zero_bonus_ranks_are_skipped_but_still_consume_the_rank():
    app = make_app(lead_in_seconds=0)
    with app.app_context():
        (cid,) = gen_category(db, "A", n=1)
        p1, p2, p3 = _players(app, 3)
        _start(app, [0, 25, 0])
        for client in (p1, p2, p3):
            assert attempt(client, cid).get_json()["data"]["status"] == "correct"
        assert _bonus_awards() == {(_uid("p2"), None, "2nd solve: A-0", 25)}
        ranks = {
            r.account_id: (r.rank, r.award_id is not None)
            for r in SpeedrunSolveBonus.query.all()
        }
        assert ranks == {
            _uid("p1"): (1, False),
            _uid("p2"): (2, True),
            _uid("p3"): (3, False),
        }
    destroy_ctfd(app)


def test_bonus_is_idempotent_and_survives_out_of_order_commits():
    app = make_app(lead_in_seconds=0)
    with app.app_context():
        (cid,) = gen_category(db, "A", n=1)
        register_user(app, name="early", email="early@examplectf.com")
        register_user(app, name="late", email="late@examplectf.com")
        early, late = _uid("early"), _uid("late")
        _start(app, [50, 30, 10])
        t = datetime.datetime.utcnow()
        challenge = Challenges.query.get(cid)

        # Commits raced: the later solve is visible (and its listener runs)
        # before the earlier one is committed, so it claims rank 1 ...
        s2 = gen_solve(db, user_id=late, challenge_id=cid)
        s2.date = t + datetime.timedelta(seconds=1)
        db.session.commit()
        assert award_solve_bonus(challenge, Users.query.get(late)).rank == 1
        # ... then the earlier solve lands: its real rank (1) is taken, so it
        # falls back to the lowest free rank instead of losing its bonus.
        s1 = gen_solve(db, user_id=early, challenge_id=cid)
        s1.date = t
        db.session.commit()
        assert award_solve_bonus(challenge, Users.query.get(early)).rank == 2
        # Re-running the listener (retries, duplicate calls) never re-awards
        for _ in range(3):
            assert award_solve_bonus(challenge, Users.query.get(early)) is None
            solve_bonus_listener(challenge, Users.query.get(late), None)
        assert Awards.query.filter_by(category="Speedrun bonus").count() == 2
        assert SpeedrunSolveBonus.query.count() == 2
        assert {a.value for a in Awards.query.all()} == {50, 30}
    destroy_ctfd(app)


def test_solver_outside_top_three_or_not_solved_gets_nothing():
    app = make_app(lead_in_seconds=0)
    with app.app_context():
        (cid,) = gen_category(db, "A", n=1)
        register_user(app, name="nosolve", email="nosolve@examplectf.com")
        _start(app, [50, 30, 10])
        challenge = Challenges.query.get(cid)
        assert award_solve_bonus(challenge, Users.query.get(_uid("nosolve"))) is None
        assert Awards.query.count() == 0
    destroy_ctfd(app)


def test_teams_mode_awards_the_team():
    app = make_app(user_mode="teams", lead_in_seconds=0)
    with app.app_context():
        (cid,) = gen_category(db, "A", n=1)
        red = gen_team(db, name="red", email="red@examplectf.com", member_count=2)
        blue = gen_team(db, name="blue", email="blue@examplectf.com", member_count=1)
        hidden = gen_team(
            db, name="hid", email="hid@examplectf.com", member_count=1, hidden=True
        )
        logins = []
        for team in (hidden, red, blue):
            member = team.members[-1]
            member.password = "password"
            logins.append((member.name, member.id, team.id))
        db.session.commit()
        _start(app, [40, 20, 0])
        clients = {name: login_as_user(app, name) for name, _, _ in logins}
        for name, _, _ in logins:
            r = attempt(clients[name], cid)
            assert r.get_json()["data"]["status"] == "correct"

        (_, red_user, red_id), (_, blue_user, blue_id) = logins[1], logins[2]
        assert _bonus_awards() == {
            (red_user, red_id, "1st solve: A-0", 40),
            (blue_user, blue_id, "2nd solve: A-0", 20),
        }
        scores = _scores()
        assert scores["red"] == 140 and scores["blue"] == 120
        assert "hid" not in scores
    destroy_ctfd(app)


def test_no_bonus_in_jeopardy_mode():
    app = make_app(game_mode="jeopardy")
    with app.app_context():
        (cid,) = gen_category(db, "A", n=1)
        save_settings({"solve_bonuses": [50, 30, 10]})
        (p1,) = _players(app, 1)
        assert attempt(p1, cid).get_json()["data"]["status"] == "correct"
        assert Awards.query.count() == 0
        assert SpeedrunSolveBonus.query.count() == 0
        assert _scores()["p1"] == 100
    destroy_ctfd(app)


def test_solve_bonuses_setting_validation():
    app = make_app()
    with app.app_context():
        admin = login_as_user(app, "admin")
        r = admin.get("/api/v1/speedrun/admin/settings")
        assert r.get_json()["data"]["settings"]["solve_bonuses"] == [0, 0, 0]
        for bad in ([1, 2], [-1, 0, 0], ["x", 0, 0], 5, [1, 2, 3, 4], [True, 0, 0]):
            r = admin.patch(
                "/api/v1/speedrun/admin/settings", json={"solve_bonuses": bad}
            )
            assert r.status_code == 400, bad
        r = admin.patch(
            "/api/v1/speedrun/admin/settings", json={"solve_bonuses": [100, "50", 0]}
        )
        assert r.status_code == 200
        assert r.get_json()["data"]["settings"]["solve_bonuses"] == [100, 50, 0]
        assert state(app.test_client())["solve_bonuses"] == [100, 50, 0]
        assert admin_action(admin, "reset").status_code == 200
    destroy_ctfd(app)
