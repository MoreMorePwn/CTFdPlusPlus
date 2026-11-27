#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
During a scoreboard freeze, dynamic challenge values must not reveal post-freeze
solves to non-admins. Admins keep seeing live values, and clearing the freeze
makes the live values public again.
"""

import re

from freezegun import freeze_time

from CTFd.cache import clear_challenges, clear_standings
from CTFd.models import Challenges, Users
from CTFd.plugins.challenges import calculate_value
from CTFd.utils import set_config
from CTFd.utils.challenge_values import get_frozen_challenge_values
from CTFd.utils.scores import get_standings
from tests.helpers import (
    create_ctfd,
    destroy_ctfd,
    gen_challenge,
    gen_solve,
    gen_team,
    gen_user,
    login_as_user,
)

# 2017-10-06 04:00:00 UTC
FREEZE = "1507262400"

LIVE = 70  # 4 solves: 100 - 10 * 3
FROZEN = 90  # 2 pre-freeze solves: 100 - 10 * 1


def setup_frozen_board(app):
    """
    One linear dynamic challenge (100, -10 per solve) solved twice before the
    freeze and twice after it, plus a static 50 point challenge.
    Users: user1 (id 2), user2 (id 3) solve before; user3 (4), user4 (5) after.
    """
    set_config("freeze", FREEZE)
    dynamic = gen_challenge(
        app.db,
        name="dynamic",
        value=100,
        function="linear",
        initial=100,
        decay=10,
        minimum=10,
    )
    static = gen_challenge(app.db, name="static", value=50)
    dynamic_id, static_id = dynamic.id, static.id

    for i in range(1, 5):
        gen_user(app.db, name=f"user{i}", email=f"user{i}@examplectf.com")

    with freeze_time("2017-10-4"):
        gen_solve(app.db, user_id=2, challenge_id=dynamic_id)
        gen_solve(app.db, user_id=2, challenge_id=static_id)
        gen_solve(app.db, user_id=3, challenge_id=dynamic_id)
    with freeze_time("2017-10-8"):
        gen_solve(app.db, user_id=4, challenge_id=dynamic_id)
        gen_solve(app.db, user_id=5, challenge_id=dynamic_id)

    # The solve path recalculates the live value after every solve
    calculate_value(Challenges.query.filter_by(id=dynamic_id).first())
    clear_standings()
    clear_challenges()
    return dynamic_id, static_id


def challenge_values(client, admin_view=False):
    url = "/api/v1/challenges" + ("?view=admin" if admin_view else "")
    r = client.get(url)
    assert r.status_code == 200
    return {c["name"]: c["value"] for c in r.get_json()["data"]}


def rendered_value(view_html):
    match = re.search(r'class="challenge-value[^"]*">\s*(\d+)\s*<', view_html)
    assert match, view_html
    return int(match.group(1))


def test_live_value_still_decays_after_freeze():
    """Post-freeze solves still update the stored (live/admin) value."""
    app = create_ctfd()
    with app.app_context():
        dynamic_id, _ = setup_frozen_board(app)
        assert Challenges.query.filter_by(id=dynamic_id).first().value == LIVE
        assert get_frozen_challenge_values() == {dynamic_id: FROZEN}
    destroy_ctfd(app)


def test_challenge_board_shows_freeze_time_values_to_players():
    app = create_ctfd()
    with app.app_context():
        dynamic_id, _ = setup_frozen_board(app)

        with login_as_user(app, "user1") as client:
            assert challenge_values(client) == {"dynamic": FROZEN, "static": 50}

            r = client.get(f"/api/v1/challenges/{dynamic_id}")
            data = r.get_json()["data"]
            assert data["value"] == FROZEN
            assert rendered_value(data["view"]) == FROZEN
            # The solve count was already frozen; value now matches it
            assert data["solves"] == 2

        with login_as_user(app, "admin") as client:
            assert challenge_values(client, admin_view=True) == {
                "dynamic": LIVE,
                "static": 50,
            }
            r = client.get(f"/api/v1/challenges/{dynamic_id}")
            data = r.get_json()["data"]
            assert data["value"] == LIVE
            assert rendered_value(data["view"]) == LIVE

        # Nothing was written back to the challenge row
        assert Challenges.query.filter_by(id=dynamic_id).first().value == LIVE
    destroy_ctfd(app)


def test_scoreboard_and_graphs_use_freeze_time_values():
    app = create_ctfd()
    with app.app_context():
        dynamic_id, _ = setup_frozen_board(app)

        with app.test_client() as client:
            r = client.get("/api/v1/scoreboard")
            scores = {row["name"]: row["score"] for row in r.get_json()["data"]}
            assert scores == {"user1": FROZEN + 50, "user2": FROZEN}

            r = client.get("/api/v1/scoreboard/top/10")
            top = r.get_json()["data"]
            for entry in top.values():
                for solve in entry["solves"]:
                    if solve["challenge_id"] == dynamic_id:
                        assert solve["value"] == FROZEN
            assert top["1"]["score"] == FROZEN + 50

        # Admin standings use live values and include post-freeze solves
        admin_scores = {row.name: int(row.score) for row in get_standings(admin=True)}
        assert admin_scores == {
            "user1": LIVE + 50,
            "user2": LIVE,
            "user3": LIVE,
            "user4": LIVE,
        }
    destroy_ctfd(app)


def test_account_pages_use_freeze_time_values():
    app = create_ctfd()
    with app.app_context():
        dynamic_id, _ = setup_frozen_board(app)

        user1 = Users.query.filter_by(name="user1").first()
        assert user1.get_score(admin=False) == FROZEN + 50
        assert user1.get_score(admin=True) == LIVE + 50

        with login_as_user(app, "user1") as client:
            r = client.get("/api/v1/users/2/solves")
            values = {
                s["challenge_id"]: s["challenge"]["value"] for s in r.get_json()["data"]
            }
            assert values[dynamic_id] == FROZEN

            r = client.get("/api/v1/users/2")
            assert r.get_json()["data"]["score"] == FROZEN + 50

            r = client.get("/users/2")
            assert r.status_code == 200

        # A player who solved after the freeze sees their own solve, valued
        # at the freeze-time value rather than the live one
        with login_as_user(app, "user3") as client:
            r = client.get("/api/v1/users/me")
            assert r.get_json()["data"]["score"] == FROZEN

            r = client.get("/api/v1/users/me/solves")
            solves = r.get_json()["data"]
            assert [s["challenge"]["value"] for s in solves] == [FROZEN]

            r = client.get("/user")
            assert r.status_code == 200

        with login_as_user(app, "admin") as client:
            r = client.get("/api/v1/users/4/solves")
            solves = r.get_json()["data"]
            assert [s["challenge"]["value"] for s in solves] == [LIVE]
    destroy_ctfd(app)


def test_lifting_freeze_restores_live_values():
    app = create_ctfd()
    with app.app_context():
        setup_frozen_board(app)

        set_config("freeze", None)
        clear_standings()
        clear_challenges()
        assert get_frozen_challenge_values() == {}

        with login_as_user(app, "user1") as client:
            assert challenge_values(client) == {"dynamic": LIVE, "static": 50}
            r = client.get("/api/v1/scoreboard")
            scores = {row["name"]: row["score"] for row in r.get_json()["data"]}
            assert scores == {
                "user1": LIVE + 50,
                "user2": LIVE,
                "user3": LIVE,
                "user4": LIVE,
            }
    destroy_ctfd(app)


def test_future_freeze_does_not_change_values():
    """Before the freeze time every solve counts, so nothing is overridden."""
    app = create_ctfd()
    with app.app_context():
        dynamic_id, _ = setup_frozen_board(app)
        set_config("freeze", "4102444800")  # 2100-01-01
        clear_standings()
        clear_challenges()
        assert get_frozen_challenge_values() == {}
        with login_as_user(app, "user1") as client:
            assert challenge_values(client)["dynamic"] == LIVE
    destroy_ctfd(app)


def test_team_mode_scores_use_freeze_time_values():
    app = create_ctfd(user_mode="teams")
    with app.app_context():
        set_config("freeze", FREEZE)
        chal = gen_challenge(
            app.db,
            name="dynamic",
            value=100,
            function="linear",
            initial=100,
            decay=10,
            minimum=10,
        )
        chal_id = chal.id
        teams = []
        for i in range(4):
            team = gen_team(
                app.db,
                name=f"team{i}",
                email=f"team{i}@examplectf.com",
                member_count=1,
            )
            teams.append((team.id, team.members[0].id, team.members[0].name))

        with freeze_time("2017-10-4"):
            for team_id, user_id, _ in teams[:2]:
                gen_solve(
                    app.db, user_id=user_id, team_id=team_id, challenge_id=chal_id
                )
        with freeze_time("2017-10-8"):
            for team_id, user_id, _ in teams[2:]:
                gen_solve(
                    app.db, user_id=user_id, team_id=team_id, challenge_id=chal_id
                )
        calculate_value(Challenges.query.filter_by(id=chal_id).first())
        clear_standings()
        clear_challenges()

        with app.test_client() as client:
            r = client.get("/api/v1/scoreboard")
            scores = {row["name"]: row["score"] for row in r.get_json()["data"]}
            assert scores == {"team0": FROZEN, "team1": FROZEN}

        # A team that solved after the freeze sees its own solve at the frozen value
        late_member = teams[3][2]
        with login_as_user(app, late_member) as client:
            r = client.get("/api/v1/teams/me")
            assert r.get_json()["data"]["score"] == FROZEN
            r = client.get("/team")
            assert r.status_code == 200
    destroy_ctfd(app)
