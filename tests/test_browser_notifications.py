"""The notifications page offers an opt-in toggle for native browser notifications."""

import json
import os

import pytest

from tests.helpers import create_ctfd, destroy_ctfd, gen_user, login_as_user

CORE_STATIC = os.path.join(
    os.path.dirname(os.path.dirname(__file__)), "CTFd", "themes", "core", "static"
)


@pytest.mark.parametrize("theme", [None, "ncw2026"])
def test_notifications_page_has_browser_notification_toggle(theme):
    app = create_ctfd(ctf_theme=theme)
    with app.app_context():
        gen_user(app.db, name="player", email="player@examplectf.com")
        with login_as_user(app, "player") as client:
            r = client.get("/notifications")
            assert r.status_code == 200
            html = r.get_data(as_text=True)
            assert 'x-data="browserNotifications"' in html
            assert '@click="toggle()"' in html
    destroy_ctfd(app)


def test_built_core_bundle_registers_browser_notifications():
    with open(os.path.join(CORE_STATIC, "manifest.json")) as f:
        manifest = json.load(f)
    index = manifest["assets/js/index.js"]["file"]
    with open(os.path.join(CORE_STATIC, index)) as f:
        bundle = f.read()
    assert "browserNotifications" in bundle
    assert "ctfd-notification-" in bundle
