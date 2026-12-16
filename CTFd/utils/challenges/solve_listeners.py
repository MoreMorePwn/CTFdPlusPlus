"""Post-solve listeners.

Plugins can react to a correct solve once it is committed:
``fn(challenge, user, team)`` is called by the challenge attempt flow after
``chal_class.solve(...)`` succeeded (``team`` is None in users mode). Listeners
run in the request, after the solve's transaction; an exception in one is
logged and never turns a saved solve into an error.

Listeners are registered per application (``app.extensions``) so several CTFd
apps in one process (tests) never share them.
"""

from flask import current_app

SOLVE_LISTENERS_KEY = "ctfd_solve_listeners"


def _listeners(app=None):
    if app is None:
        try:
            app = current_app._get_current_object()
        except RuntimeError:
            return []
    return app.extensions.setdefault(SOLVE_LISTENERS_KEY, [])


def register_solve_listener(fn, app=None):
    listeners = _listeners(app)
    if fn not in listeners:
        listeners.append(fn)


def notify_solve_listeners(challenge, user, team=None):
    for fn in list(_listeners()):
        try:
            fn(challenge, user, team)
        except Exception:
            current_app.logger.exception("Solve listener %r failed", fn)
