"""Speedrun HTTP endpoints.

Plain blueprints (not flask-restx namespaces) so they can be registered from
the plugin's load() on every app instance.

    GET   /api/v1/speedrun/state             public timeline state
    GET   /api/v1/speedrun/admin/settings    settings + categories   (admin)
    PATCH /api/v1/speedrun/admin/settings    partial settings        (admin)
    POST  /api/v1/speedrun/admin/<action>    timeline controls       (admin)
    GET   /admin/event                       Event page: game format, timing, speedrun
    GET   /admin/speedrun                    redirect to /admin/event
"""

import functools

from flask import Blueprint, jsonify, redirect, render_template, request, url_for

from CTFd.plugins.speedrun import engine
from CTFd.plugins.speedrun.settings import (
    SettingsError,
    game_mode,
    get_settings,
    save_settings,
    set_game_mode,
    validate_settings,
)
from CTFd.cache import clear_challenges, clear_config, clear_standings
from CTFd.utils import get_config, set_config
from CTFd.utils.decorators import admins_only
from CTFd.utils.user import is_admin

speedrun_api = Blueprint("speedrun_api", __name__, url_prefix="/api/v1/speedrun")
speedrun_admin = Blueprint(
    "speedrun", __name__, template_folder="templates", url_prefix="/admin"
)


def _error(message, status=400):
    return jsonify({"success": False, "errors": [message]}), status


def _admin_api(f):
    @functools.wraps(f)
    def wrapper(*args, **kwargs):
        if not is_admin():
            return _error("You must be an admin to manage the speedrun", 403)
        return f(*args, **kwargs)

    return wrapper


# Jeopardy timing that would fight the waves: start/end gate every challenge through
# during_ctf_time_only, and the CTF-wide pause blocks submissions. The speedrun
# schedule and its own pause replace them, so they are cleared on the switch.
JEOPARDY_TIMING_KEYS = ("start", "end", "paused")
ACTIVE_STATUSES = ("scheduled", "running", "paused")


def switch_game_mode(mode, reset=False):
    """Change the game format. Returns the config keys that were cleared.

    Switching to speedrun clears the jeopardy start/end/pause. Switching back to
    jeopardy while a speedrun is scheduled, running or paused needs ``reset``.
    """
    if mode not in ("jeopardy", "speedrun"):
        raise SettingsError("game_mode must be 'jeopardy' or 'speedrun'")
    cleared = []
    if mode == "jeopardy" and game_mode() == "speedrun":
        status = engine.snapshot(run_advance=False).status
        if status in ACTIVE_STATUSES:
            if not reset:
                raise SettingsError(
                    f"A speedrun is {status}: reset it before switching to Jeopardy"
                )
            engine.run_action("reset", {})
    if mode == "speedrun":
        for key in JEOPARDY_TIMING_KEYS:
            if get_config(key) not in (None, "", False):
                set_config(key, None)
                cleared.append(key)
        if cleared:
            clear_config()
            clear_standings()
            clear_challenges()
    set_game_mode(mode)
    return cleared


def _payload():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def _settings_response():
    categories = engine.all_categories()
    settings = get_settings()
    excluded = set(settings["excluded_categories"])
    return {
        "game_mode": game_mode(),
        "settings": settings,
        "categories": [
            {
                "name": name,
                "visible_challenges": counts["visible"],
                "total_challenges": counts["total"],
                "excluded": name in excluded,
            }
            for name, counts in sorted(categories.items())
        ],
    }


@speedrun_api.route("/state", methods=["GET"])
def state():
    # Full admins also get the admin extras ("remaining", "settings", ...);
    # assistants only count as admins on their permitted paths, so they get
    # those from /admin/state.
    data = engine.serialize(engine.current_state(), admin=is_admin())
    return jsonify({"success": True, "data": data})


@speedrun_api.route("/admin/state", methods=["GET"])
@_admin_api
def admin_state():
    data = engine.serialize(engine.current_state(), admin=True)
    return jsonify({"success": True, "data": data})


@speedrun_api.route("/admin/settings", methods=["GET"])
@_admin_api
def admin_settings():
    return jsonify({"success": True, "data": _settings_response()})


@speedrun_api.route("/admin/settings", methods=["PATCH"])
@_admin_api
def admin_settings_patch():
    data = _payload()
    mode = data.pop("game_mode", None)
    try:
        # Validate everything before applying anything: a bad setting must not
        # leave the game mode switched (and start/end/pause cleared).
        if data:
            validate_settings(data)
        if mode is not None:
            switch_game_mode(mode)
        if data:
            save_settings(data)
    except SettingsError as e:
        return _error(str(e))
    engine.notify()
    return jsonify({"success": True, "data": _settings_response()})


@speedrun_api.route("/admin/<action>", methods=["POST"])
@_admin_api
def admin_action(action):
    payload = _payload()
    cleared = None
    if action == "game_mode":
        try:
            cleared = switch_game_mode(
                payload.get("mode"), reset=bool(payload.get("reset"))
            )
        except SettingsError as e:
            return _error(str(e))
        engine.notify()
        snap = engine.snapshot(run_advance=False)
    else:
        try:
            snap = engine.run_action(action, payload)
        except engine.ActionError as e:
            return _error(e.message, 404 if action not in engine.ACTIONS else 400)
    data = engine.serialize(snap, admin=True)
    data["game_mode"] = game_mode()
    if cleared is not None:
        data["cleared"] = cleared
    return jsonify({"success": True, "data": data})


def _config_value(key):
    value = get_config(key)
    return None if value in (None, "") else value


@speedrun_admin.route("/event", methods=["GET"])
@admins_only
def admin_event():
    mode = game_mode()
    event = {
        "game_mode": mode,
        "start": _config_value("start"),
        "end": _config_value("end"),
        "freeze": _config_value("freeze"),
        "view_after_ctf": bool(get_config("view_after_ctf")),
        "paused": bool(get_config("paused")),
        "speedrun_status": engine.snapshot(run_advance=False).status,
    }
    return render_template("speedrun/admin.html", event=event, game_mode=mode)


@speedrun_admin.route("/speedrun", methods=["GET"])
@admins_only
def admin_speedrun():
    return redirect(url_for("speedrun.admin_event"))
