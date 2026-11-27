# -*- coding: utf-8 -*-
"""The announcer bot must not announce solves made after the scoreboard freeze."""

import time
from unittest.mock import Mock, patch

from CTFd.models import AnnouncerBotLogs
from CTFd.utils import set_config
from CTFd.utils.announcer_bot import FREEZE_SUPPRESSED_ERROR
from tests.helpers import (
    create_ctfd,
    destroy_ctfd,
    gen_challenge,
    gen_flag,
    gen_user,
    login_as_user,
)


def submit_flag(app, username, challenge_id, submission="flag"):
    with login_as_user(app, username) as client:
        return client.post(
            "/api/v1/challenges/attempt",
            json={"challenge_id": challenge_id, "submission": submission},
        )


def setup_announcer(app):
    set_config("announcer_bot_webhook_url", "https://discord.example/webhook")
    set_config("announcer_bot_announce_solve", "true")
    challenge = gen_challenge(app.db, name="Frozen Vault", category="web")
    gen_flag(app.db, challenge_id=challenge.id, content="flag")
    for name in ("alpha", "beta"):
        gen_user(app.db, name=name, email=f"{name}@examplectf.com")
    return challenge.id


def test_announcer_drops_solves_after_freeze():
    app = create_ctfd()
    with app.app_context():
        challenge_id = setup_announcer(app)
        set_config("freeze", str(int(time.time()) - 60))

        response = Mock(status_code=204, text="")
        with patch(
            "CTFd.utils.announcer_bot.requests.post", return_value=response
        ) as post:
            for name in ("alpha", "beta"):
                r = submit_flag(app, name, challenge_id)
                assert r.get_json()["data"]["status"] == "correct"

        # Nothing reaches Discord while frozen
        assert post.call_count == 0

        # Dropped announcements are logged as not sent, with the payload kept
        # so an admin can resend after the freeze
        logs = AnnouncerBotLogs.query.order_by(AnnouncerBotLogs.id.asc()).all()
        assert [log.event_type for log in logs] == ["first_blood", "second_blood"]
        assert all(log.success is False for log in logs)
        assert all(log.error == FREEZE_SUPPRESSED_ERROR for log in logs)
        assert all(log.payload for log in logs)
        assert all(log.response_status is None for log in logs)
    destroy_ctfd(app)


def test_announcer_still_announces_before_freeze_time():
    app = create_ctfd()
    with app.app_context():
        challenge_id = setup_announcer(app)
        # Freeze configured but not reached yet
        set_config("freeze", str(int(time.time()) + 3600))

        response = Mock(status_code=204, text="")
        with patch(
            "CTFd.utils.announcer_bot.requests.post", return_value=response
        ) as post:
            submit_flag(app, "alpha", challenge_id)

        assert post.call_count == 1
        assert post.call_args.kwargs["json"]["embeds"][0]["title"] == "First Blood"
        log = AnnouncerBotLogs.query.one()
        assert log.success is True
    destroy_ctfd(app)


def test_announcer_resumes_when_freeze_is_cleared():
    app = create_ctfd()
    with app.app_context():
        challenge_id = setup_announcer(app)
        set_config("freeze", str(int(time.time()) - 60))

        response = Mock(status_code=204, text="")
        with patch(
            "CTFd.utils.announcer_bot.requests.post", return_value=response
        ) as post:
            submit_flag(app, "alpha", challenge_id)
            assert post.call_count == 0

            set_config("freeze", None)
            submit_flag(app, "beta", challenge_id)
            assert post.call_count == 1
            assert post.call_args.kwargs["json"]["embeds"][0]["title"] == "Second Blood"
    destroy_ctfd(app)
