import pytest

from CTFd.models import Pages
from CTFd.utils import set_config
from CTFd.utils.config import get_themes
from tests.helpers import (
    create_ctfd,
    destroy_ctfd,
    gen_award,
    gen_challenge,
    gen_flag,
    gen_solve,
    gen_team,
    gen_user,
    login_as_user,
)


@pytest.fixture
def cave_app():
    app = create_ctfd(ctf_name="Deep Cave", ctf_theme="ncwsite")
    yield app
    destroy_ctfd(app)


def test_ncwsite_is_selectable(cave_app):
    with cave_app.app_context():
        assert "ncwsite" in get_themes()


def test_ncwsite_home_is_the_cave_entrance(cave_app):
    with cave_app.app_context():
        index = Pages.query.filter_by(route="index").one()
        index.content = "<p>Competition rules remain visible.</p>"
        cave_app.db.session.commit()
        client = cave_app.test_client()
        html = client.get("/").get_data(as_text=True)
        assert 'id="cv-title-name" data-cv-carve>Deep Cave' in html
        # The index page's content (CTFd's stock placeholder by default) is not rendered.
        assert "Competition rules remain visible." not in html
        assert "data-cv-countdown" in html
        assert "img/scenes/entrance-bg.webp" in html
        assert "img/logo/eagle-icon.png" in html
        # Plugins (e.g. ctfd-warden) hook into these.
        assert "cv-shaft" in html and "cv-splash" in html
        for path in (
            "css/ncwsite.css",
            "js/ncwsite.js",
            "js/category-icons.js",
            "js/speedrun-wheel.js",
            "vendor/gsap.min.js",
            "vendor/CustomEase.min.js",
            "vendor/CustomWiggle.min.js",
            "fonts/antropos.woff2",
            "fonts/saira-condensed-800.woff2",
            "fonts/quicksand.woff2",
            "img/scenes/entrance-mascot.webp",
            "img/scenes/countdown-bg.webp",
            "img/scenes/chest-1.webp",
            "img/stickers/crown.webp",
            "img/logo/eagle-icon.png",
            "sfx/manifest.json",
            "sfx/dig-1.mp3",
            "sfx/win-slam.mp3",
            "sfx/win-blood.mp3",
            "sfx/win-tick.mp3",
            "sfx/win-crack.mp3",
            "sfx/win-out.mp3",
            "sfx/win-cash-1.mp3",
            "sfx/first-blood.mp3",
            "sfx/hint.mp3",
            "sfx/spin-music.mp3",
            "sfx/spin-music-6.mp3",
            "sfx/win-boom-1.mp3",
            "sfx/win-thunder-1.mp3",
            "sfx/win-fire.mp3",
            "sfx/win-fw-1.mp3",
            "sfx/win-bank.mp3",
            "sfx/win-bell-1.mp3",
            "sfx/win-pop-1.mp3",
            "sfx/dig-5.mp3",
            "css/mine.css",
            "js/mine.js",
            "img/mine/miner-explorer.webp",
            "img/mine/miner-dog.webp",
        ):
            assert client.get(f"/themes/ncwsite/static/{path}").status_code == 200, path


def test_ncwsite_renders_every_participant_page(cave_app):
    with cave_app.app_context():
        client = cave_app.test_client()
        for route in ("/login", "/register", "/reset_password"):
            response = client.get(route)
            assert response.status_code == 200, route
            assert 'class="cv-pass"' in response.get_data(as_text=True), route
        gen_user(cave_app.db, name="digger", email="digger@examplectf.com")
        with login_as_user(cave_app, "admin") as admin:
            for route in (
                "/challenges",
                "/scoreboard",
                "/users",
                "/users/2",
                "/settings",
                "/notifications",
                "/user",
            ):
                response = admin.get(route)
                assert response.status_code == 200, route
                html = response.get_data(as_text=True)
                assert 'class="cv cv-ep-' in html, route
                assert "cv-sound" in html, route
                assert "cv-volume__bars" in html, route
                assert 'class="cv-chamber' in html, route
            assert "cv-board" in admin.get("/challenges").get_data(as_text=True)
            # The scoreboard is the mine: js/mine.js fills #cv-mine, the table stays below it.
            board = admin.get("/scoreboard").get_data(as_text=True)
            assert 'id="cv-mine"' in board and "cv-mine__lanes" in board
            assert "js/mine.js" in board and "css/mine.css" in board
            assert "&#34;tier_blood&#34;" in board and "cv-mine__stage" in board
            assert "cv-mine__sound" in board
            assert "cv-table" in board and "cv-podium" not in board
            assert "cv-roster" in admin.get("/users").get_data(as_text=True)
            assert "cv-chat" in admin.get("/notifications").get_data(as_text=True)
            # Plain background: no per-page blurred scene picture.
            html = admin.get("/scoreboard").get_data(as_text=True)
            assert "--cv-scene" not in html and "cv-world__scene" not in html


def test_ncwsite_roster_numbers_continue_across_pages(cave_app):
    with cave_app.app_context():
        for i in range(55):
            gen_user(cave_app.db, name=f"digger{i:02d}", email=f"digger{i:02d}@examplectf.com")
        with login_as_user(cave_app, "admin") as admin:
            first = admin.get("/users").get_data(as_text=True)
            assert '<span class="cv-roster__badge" aria-hidden="true">1</span>' in first
            assert '<span class="cv-roster__badge" aria-hidden="true">50</span>' in first
            second = admin.get("/users?page=2").get_data(as_text=True)
            assert 'start="51"' in second
            assert '<span class="cv-roster__badge" aria-hidden="true">51</span>' in second
            assert '<span class="cv-roster__badge" aria-hidden="true">1</span>' not in second


def test_ncwsite_team_pages(cave_app):
    with cave_app.app_context():
        set_config("user_mode", "teams")
        team = gen_team(cave_app.db, name="Spelunkers", member_count=2)
        member = team.members[0]
        challenge = gen_challenge(cave_app.db, name="Stalactite")
        gen_solve(cave_app.db, user_id=member.id, team_id=team.id, challenge_id=challenge.id)
        gen_award(cave_app.db, user_id=member.id, team_id=team.id)
        team_id = team.id
        member_name = member.name
        with login_as_user(cave_app, "admin") as admin:
            html = admin.get("/teams").get_data(as_text=True)
            assert "cv-roster" in html and "Spelunkers" in html
            html = admin.get(f"/teams/{team_id}").get_data(as_text=True)
            assert "cv-trail" in html and "Stalactite" in html
            assert "cv-awards" in html
        with login_as_user(cave_app, member_name) as player:
            html = player.get("/team").get_data(as_text=True)
            assert 'id="team-edit-modal"' in html
            assert 'x-data="CaptainMenu"' in html
            assert "cv-trail" in html
        loner = gen_user(cave_app.db, name="loner", email="loner@examplectf.com")
        assert loner.team_id is None
        with login_as_user(cave_app, "loner") as player:
            for route in ("/team", "/teams/new", "/teams/join"):
                response = player.get(route)
                assert response.status_code == 200, route
                assert 'class="cv-pass"' in response.get_data(as_text=True), route


def test_ncwsite_error_page_and_admin_isolation(cave_app):
    with cave_app.app_context():
        client = cave_app.test_client()
        response = client.get("/this-page-does-not-exist")
        assert response.status_code == 404
        assert "cv-lost" in response.get_data(as_text=True)
        with login_as_user(cave_app, "admin") as admin:
            html = admin.get("/admin/statistics").get_data(as_text=True)
            assert "ncwsite.css" not in html
            assert "cv-shaft" not in html


def test_ncwsite_challenge_view_keeps_submission_controls(cave_app):
    with cave_app.app_context():
        gen_user(cave_app.db, name="player")
        challenge = gen_challenge(cave_app.db, name="Deep Vein")
        gen_flag(cave_app.db, challenge_id=challenge.id)
        challenge_id = challenge.id
        with login_as_user(cave_app, "player") as player:
            response = player.get(f"/api/v1/challenges/{challenge_id}")
            assert response.status_code == 200
            view = response.get_json()["data"]["view"]
            assert "cv-dialog" in view
            assert 'class="challenge-name cv-dialog__name" data-cv-carve>Deep Vein' in view
            assert 'id="challenge-input"' in view
            assert 'id="challenge-submit"' in view
            assert 'name="ai_source"' in view
            assert 'id="solver-files"' in view
            assert "submitChallenge()" in view


def test_ncwsite_can_be_deselected(cave_app):
    with cave_app.app_context():
        set_config("ctf_theme", "core")
        html = cave_app.test_client().get("/").get_data(as_text=True)
        assert "ncwsite.css" not in html
