"""Speedrun gates plugged into CTFd's generic challenge/hint gate registry."""

from CTFd.plugins.speedrun import engine
from CTFd.plugins.speedrun.settings import get_settings, speedrun_enabled


def challenge_gate(challenge, user, action):
    """Only the current wave's category is visible (and solvable unless paused)."""
    if not speedrun_enabled():
        return True
    return engine.challenge_open(engine.current_state(), challenge, action)


def hint_gate(hint, user, action):
    """Hints appear at their wave mark, unless the challenge was solved before it."""
    if not speedrun_enabled():
        return True
    snap = engine.current_state()
    challenge = hint.challenge
    if challenge is None or not engine.challenge_open(snap, challenge, "hint"):
        return False
    return engine.hint_released(snap, hint)


def fast_solve_suppressor(detector_name, submission):
    return (
        detector_name == "solve_timing"
        and speedrun_enabled()
        and bool(get_settings()["disable_fast_solve_detector"])
    )
