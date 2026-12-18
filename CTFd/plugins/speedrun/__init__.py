"""Speedrun game format: timed waves, one randomly drawn category at a time.

See README.md in this directory.
"""


def load(app):
    from CTFd.plugins import (
        register_plugin_assets_directory,
        register_plugin_script,
        register_plugin_stylesheet,
    )
    from CTFd.plugins.migrations import upgrade
    from CTFd.plugins.speedrun import models  # noqa: F401  (table for create_all)
    from CTFd.plugins.speedrun.api import speedrun_admin, speedrun_api
    from CTFd.plugins.speedrun.bonuses import solve_bonus_listener
    from CTFd.plugins.speedrun.hooks import (
        challenge_gate,
        fast_solve_suppressor,
        hint_gate,
    )
    from CTFd.utils.anti_cheat import register_detector_suppressor
    from CTFd.utils.challenges.gates import (
        register_challenge_gate,
        register_hint_gate,
    )
    from CTFd.utils.challenges.solve_listeners import register_solve_listener

    upgrade(plugin_name="speedrun")
    register_plugin_assets_directory(app, base_path="/plugins/speedrun/assets/")
    app.register_blueprint(speedrun_api)
    app.register_blueprint(speedrun_admin)
    # Admin -> Event (game format, event timing, speedrun controls). The admin
    # sidebar and the Config page's Time/Pause tabs link to it when this is set.
    app.jinja_env.globals["admin_event_endpoint"] = "speedrun.admin_event"

    # game_mode is a runtime setting, so the player UI is always injected and
    # hides itself while the event runs in jeopardy mode.
    # ?v= busts the hour-long browser cache of plugin assets when speedrun.js changes.
    register_plugin_script("/plugins/speedrun/assets/speedrun.js?v=4")
    register_plugin_stylesheet("/plugins/speedrun/assets/speedrun.css")

    register_challenge_gate(challenge_gate, app=app)
    register_hint_gate(hint_gate, app=app)
    register_detector_suppressor(fast_solve_suppressor, app=app)
    register_solve_listener(solve_bonus_listener, app=app)
