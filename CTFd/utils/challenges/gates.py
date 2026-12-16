"""Pluggable challenge and hint gates.

Plugins can hide challenges (or individual hints) from non-admin players on
top of CTFd's own checks (state, modules, prerequisites, anti-cheat blocks).

A challenge gate is ``fn(challenge, user, action) -> bool`` where ``action`` is
one of ``"list"``, ``"view"``, ``"attempt"``, ``"hint"`` or ``"file"``; a hint
gate is ``fn(hint, user, action) -> bool`` with ``action`` ``"view"`` or
``"unlock"``. ``user`` may be ``None`` for anonymous visitors. Returning
``False`` hides the object: callers answer 404 exactly as if it did not exist.

Gates are registered per application (``app.extensions``) so several CTFd apps
in one process (tests) never share them. Callers are responsible for the admin
bypass: gates are only consulted for non-admin requests.
"""

from flask import current_app

CHALLENGE_GATES_KEY = "ctfd_challenge_gates"
HINT_GATES_KEY = "ctfd_hint_gates"


def _gates(key, app=None):
    if app is None:
        try:
            app = current_app._get_current_object()
        except RuntimeError:
            return []
    return app.extensions.setdefault(key, [])


def register_challenge_gate(fn, app=None):
    gates = _gates(CHALLENGE_GATES_KEY, app)
    if fn not in gates:
        gates.append(fn)


def register_hint_gate(fn, app=None):
    gates = _gates(HINT_GATES_KEY, app)
    if fn not in gates:
        gates.append(fn)


def _allowed(key, obj, user, action):
    for gate in list(_gates(key)):
        try:
            if not gate(obj, user, action):
                return False
        except Exception:
            # Fail closed: a broken gate must not expose a hidden challenge.
            current_app.logger.exception("Gate %r failed", gate)
            return False
    return True


def challenge_allowed(challenge, user, action):
    """True unless a registered gate hides ``challenge`` for ``action``."""
    if challenge is None:
        return True
    return _allowed(CHALLENGE_GATES_KEY, challenge, user, action)


def hint_allowed(hint, user, action="view"):
    """True unless a registered gate hides ``hint`` for ``action``."""
    if hint is None:
        return True
    return _allowed(HINT_GATES_KEY, hint, user, action)


def filter_allowed_challenges(challenges, user, action="list"):
    if not _gates(CHALLENGE_GATES_KEY):
        return challenges
    return [c for c in challenges if challenge_allowed(c, user, action)]
