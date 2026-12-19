"""Speedrun settings: the `game_mode` switch and the `speedrun_settings` JSON."""

import json

from CTFd.utils import get_config, set_config

GAME_MODE_KEY = "game_mode"
SETTINGS_KEY = "speedrun_settings"
GAME_MODES = ("jeopardy", "speedrun")

MAX_SECONDS = 7 * 24 * 3600

DEFAULTS = {
    "wave_seconds": 1800,
    "rest_seconds": 300,
    "lead_in_seconds": 120,
    # A rest draws the next category this long before its wave opens (a shorter
    # rest draws as soon as it starts)
    "draw_seconds": 120,
    "overrides": {},
    "excluded_categories": [],
    "hint_marks": [600, 1200, 1800],
    "spin_duration_ms": 6000,
    "disable_fast_solve_detector": True,
    # Extra points for the 1st, 2nd and 3rd eligible solver of each challenge
    "solve_bonuses": [0, 0, 0],
}

SOLVE_BONUS_RANKS = 3
MAX_SOLVE_BONUS = 1000000


class SettingsError(ValueError):
    pass


def game_mode():
    mode = get_config(GAME_MODE_KEY)
    return mode if mode in GAME_MODES else "jeopardy"


def speedrun_enabled():
    return game_mode() == "speedrun"


def set_game_mode(mode):
    if mode not in GAME_MODES:
        raise SettingsError("game_mode must be 'jeopardy' or 'speedrun'")
    set_config(GAME_MODE_KEY, mode)


def _copy_defaults():
    return json.loads(json.dumps(DEFAULTS))


def get_settings():
    settings = _copy_defaults()
    raw = get_config(SETTINGS_KEY)
    if isinstance(raw, str) and raw:
        try:
            stored = json.loads(raw)
        except ValueError:
            stored = {}
        if isinstance(stored, dict):
            for key in DEFAULTS:
                if key in stored:
                    settings[key] = stored[key]
    # Stored values were validated on save; re-validate defensively so a
    # hand-edited config row can never crash the engine.
    try:
        return _validate(settings)
    except SettingsError:
        return _copy_defaults()


def _int(value, name, minimum, maximum=MAX_SECONDS):
    if isinstance(value, bool):
        raise SettingsError(f"{name} must be an integer")
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise SettingsError(f"{name} must be an integer")
    if isinstance(value, float) and value != number:
        raise SettingsError(f"{name} must be an integer")
    if number < minimum or number > maximum:
        raise SettingsError(f"{name} must be between {minimum} and {maximum}")
    return number


def _bool(value, name):
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.lower() in ("true", "false"):
        return value.lower() == "true"
    if value in (0, 1):
        return bool(value)
    raise SettingsError(f"{name} must be true or false")


def _validate(settings):
    out = {
        "wave_seconds": _int(settings["wave_seconds"], "wave_seconds", 1),
        "rest_seconds": _int(settings["rest_seconds"], "rest_seconds", 0),
        "lead_in_seconds": _int(settings["lead_in_seconds"], "lead_in_seconds", 0),
        "draw_seconds": _int(settings["draw_seconds"], "draw_seconds", 0),
        "spin_duration_ms": _int(
            settings["spin_duration_ms"], "spin_duration_ms", 0, 120000
        ),
        "disable_fast_solve_detector": _bool(
            settings["disable_fast_solve_detector"], "disable_fast_solve_detector"
        ),
    }

    bonuses = settings.get("solve_bonuses")
    bonuses = [0] * SOLVE_BONUS_RANKS if bonuses is None else bonuses
    if not isinstance(bonuses, list) or len(bonuses) != SOLVE_BONUS_RANKS:
        raise SettingsError(
            "solve_bonuses must be a list of 3 points values [1st, 2nd, 3rd]"
        )
    out["solve_bonuses"] = [
        _int(b, "solve_bonuses entries", 0, MAX_SOLVE_BONUS) for b in bonuses
    ]

    overrides = settings.get("overrides")
    overrides = {} if overrides is None else overrides
    if not isinstance(overrides, dict):
        raise SettingsError("overrides must be an object keyed by category")
    clean_overrides = {}
    for category, override in overrides.items():
        if not isinstance(category, str) or not category:
            raise SettingsError("override categories must be non-empty strings")
        if override is None:
            continue
        if not isinstance(override, dict):
            raise SettingsError(f"override for {category} must be an object")
        entry = {}
        for key, minimum in (("wave_seconds", 1), ("rest_seconds", 0)):
            value = override.get(key)
            if value is None or value == "":
                entry[key] = None
            else:
                entry[key] = _int(value, f"{category} {key}", minimum)
        if entry["wave_seconds"] is not None or entry["rest_seconds"] is not None:
            clean_overrides[category] = entry
    out["overrides"] = clean_overrides

    excluded = settings.get("excluded_categories")
    excluded = [] if excluded is None else excluded
    if not isinstance(excluded, list) or not all(isinstance(c, str) for c in excluded):
        raise SettingsError("excluded_categories must be a list of category names")
    out["excluded_categories"] = sorted(set(excluded))

    marks = settings.get("hint_marks")
    marks = [] if marks is None else marks
    if not isinstance(marks, list):
        raise SettingsError("hint_marks must be a list of seconds")
    out["hint_marks"] = sorted(_int(m, "hint_marks entries", 0) for m in marks)
    return out


def validate_settings(partial):
    """Merge ``partial`` into the stored settings and validate; stores nothing."""
    if not isinstance(partial, dict):
        raise SettingsError("settings must be a JSON object")
    unknown = set(partial) - set(DEFAULTS)
    if unknown:
        raise SettingsError("unknown settings: " + ", ".join(sorted(unknown)))
    merged = get_settings()
    merged.update(partial)
    return _validate(merged)


def save_settings(partial):
    """Merge ``partial`` into the stored settings, validate and persist."""
    clean = validate_settings(partial)
    set_config(SETTINGS_KEY, json.dumps(clean))
    return clean


def wave_seconds_for(settings, category):
    override = settings["overrides"].get(category) or {}
    value = override.get("wave_seconds")
    return settings["wave_seconds"] if value is None else value


def rest_seconds_after(settings, category):
    override = settings["overrides"].get(category) or {}
    value = override.get("rest_seconds")
    return settings["rest_seconds"] if value is None else value
