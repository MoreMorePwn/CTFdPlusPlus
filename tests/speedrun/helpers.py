import datetime
import os
import uuid
from contextlib import contextmanager

from freezegun import freeze_time

from CTFd.plugins.speedrun import engine
from CTFd.plugins.speedrun.settings import save_settings
from CTFd.utils import set_config
from tests.helpers import create_ctfd, gen_challenge, gen_file, gen_flag

BASE = datetime.datetime(2026, 1, 1, 12, 0, 0)


def at(seconds):
    return BASE + datetime.timedelta(seconds=seconds)


def ms(seconds):
    return engine.to_ms(at(seconds))


def make_app(game_mode="speedrun", user_mode="users", **settings):
    """A plugin-enabled CTFd. Must be created before freezing time."""
    app = create_ctfd(enable_plugins=True, user_mode=user_mode)
    with app.app_context():
        if game_mode:
            set_config("game_mode", game_mode)
        defaults = {"lead_in_seconds": 60, "wave_seconds": 100, "rest_seconds": 30}
        defaults.update(settings)
        save_settings(defaults)
    return app


@contextmanager
def clock(start=BASE):
    freezer = freeze_time(start)
    frozen = freezer.start()
    try:
        yield frozen
    finally:
        freezer.stop()


def move(frozen, seconds):
    frozen.move_to(at(seconds))


def gen_category(db, category, n=2, flag="flag", with_file=False, app=None):
    """``n`` visible challenges in ``category`` (flag ``flag``). Returns ids."""
    ids = []
    for i in range(n):
        chal = gen_challenge(db, name=f"{category}-{i}", category=category)
        gen_flag(db, challenge_id=chal.id, content=flag)
        if with_file:
            write_file(app, db, chal.id, f"{category}-{i}.txt")
        ids.append(chal.id)
    return ids


def write_file(app, db, challenge_id, name):
    folder = uuid.uuid4().hex
    root = app.config.get("UPLOAD_FOLDER")
    os.makedirs(os.path.join(root, folder), exist_ok=True)
    with open(os.path.join(root, folder, name), "w") as f:
        f.write("speedrun file")
    location = f"{folder}/{name}"
    gen_file(db, location=location, challenge_id=challenge_id)
    return location


def state(client):
    r = client.get("/api/v1/speedrun/state")
    assert r.status_code == 200
    return r.get_json()["data"]


def admin_action(client, action, payload=None):
    return client.post(f"/api/v1/speedrun/admin/{action}", json=payload or {})


def list_names(client):
    r = client.get("/api/v1/challenges")
    assert r.status_code == 200, r.status_code
    return sorted(c["name"] for c in r.get_json()["data"])


def attempt(client, challenge_id, submission="flag"):
    return client.post(
        "/api/v1/challenges/attempt",
        json={"challenge_id": challenge_id, "submission": submission},
    )
