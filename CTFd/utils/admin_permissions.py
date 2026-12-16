import json

from flask import has_request_context, request, session

from CTFd.models import Users

ASSISTANT_TYPE = "assistant"
FULL_ADMIN_TYPE = "admin"

ASSISTANT_PERMISSION_DEFINITIONS = [
    ("statistics", "Statistics"),
    ("notifications", "Notifications"),
    ("tickets", "Tickets"),
    ("pages", "Pages"),
    ("users_read", "Users Read"),
    ("users_write", "Users Write"),
    ("teams_read", "Teams Read"),
    ("teams_write", "Teams Write"),
    ("scoreboard", "Scoreboard"),
    ("post_revoke_calc_read", "Post-Revoke Calc Read"),
    ("post_revoke_calc_write", "Post-Revoke Calc Write"),
    ("challenges", "Challenges"),
    ("modules", "Modules"),
    ("audiences", "Audiences"),
    ("submissions_read", "Submissions Read"),
    ("submissions_write", "Submissions Write"),
    ("anti_cheat", "Anti-Cheat"),
    ("awards", "Awards"),
    ("comments", "Comments"),
    ("files", "Files"),
    ("config", "Config"),
    ("import_export", "Import / Export"),
    ("plugins", "Plugins"),
]

ASSISTANT_PERMISSION_KEYS = {
    permission for permission, _label in ASSISTANT_PERMISSION_DEFINITIONS
}

ASSISTANT_PERMISSION_IMPLICATIONS = {
    "users_write": ["users_read"],
    "teams_write": ["teams_read"],
    "submissions_write": ["submissions_read"],
    "post_revoke_calc_write": ["post_revoke_calc_read"],
}

LEGACY_PERMISSION_EXPANSIONS = {
    "users": ["users_read", "users_write"],
    "teams": ["teams_read", "teams_write"],
    "submissions": ["submissions_read", "submissions_write"],
}

ADMIN_ENDPOINT_PERMISSIONS = {
    "admin.statistics": {"statistics"},
    "admin.notifications": {"notifications"},
    "admin.tickets": {"tickets"},
    "admin.pages_listing": {"pages"},
    "admin.pages_new": {"pages"},
    "admin.pages_preview": {"pages"},
    "admin.pages_detail": {"pages"},
    "admin.users_listing": {"users_read"},
    "admin.users_new": {"users_write"},
    "admin.users_detail": {"users_read"},
    "admin.teams_listing": {"teams_read"},
    "admin.teams_new": {"teams_write"},
    "admin.teams_detail": {"teams_read"},
    "admin.scoreboard_listing": {"scoreboard"},
    "admin.post_revoke_calc": {"post_revoke_calc_read", "post_revoke_calc_write"},
    "admin.post_revoke_calc_export": {
        "post_revoke_calc_read",
        "post_revoke_calc_write",
    },
    "admin.post_revoke_calc_reset": {"config"},
    "admin.challenges_listing": {"challenges"},
    "admin.challenges_detail": {"challenges"},
    "admin.challenges_preview": {"challenges"},
    "admin.challenges_new": {"challenges"},
    "admin.modules_listing": {"modules"},
    "admin.modules_new": {"modules"},
    "admin.modules_detail": {"modules"},
    "admin.audiences_listing": {"audiences"},
    "admin.audiences_new": {"audiences"},
    "admin.audiences_detail": {"audiences"},
    "admin.submissions_listing": {"submissions_read"},
    "admin.anti_cheat": {"anti_cheat"},
    "admin.anti_cheat_review": {"anti_cheat"},
    "admin.anti_cheat_settings": {"anti_cheat"},
    "admin.anti_cheat_accounts": {"anti_cheat"},
    "admin.anti_cheat_account": {"anti_cheat"},
    "admin.anti_cheat_fast_solves": {"anti_cheat"},
    "admin.config": {"config"},
    "admin.import_ctf": {"import_export"},
    "admin.export_ctf": {"import_export"},
    "admin.import_csv": {"import_export"},
    "admin.export_csv": {"import_export"},
    "admin.plugin": {"plugins"},
    # Speedrun game format plugin (CTFd/plugins/speedrun)
    # Admin -> Event edits core timing configs too, so it needs "config".
    "speedrun.admin_event": {"config"},
    "speedrun.admin_speedrun": {"config"},
}

API_PATH_PERMISSIONS = [
    ("/api/v1/statistics", {"statistics"}),
    ("/api/v1/notifications", {"notifications"}),
    ("/api/v1/tickets", {"tickets"}),
    ("/api/v1/pages", {"pages"}),
    (
        "/api/v1/users",
        {
            "GET": {"users_read"},
            "POST": {"users_write"},
            "PATCH": {"users_write"},
            "DELETE": {"users_write"},
        },
    ),
    (
        "/api/v1/teams",
        {
            "GET": {"teams_read"},
            "POST": {"teams_write"},
            "PATCH": {"teams_write"},
            "DELETE": {"teams_write"},
        },
    ),
    ("/api/v1/scoreboard", {"scoreboard"}),
    (
        "/api/v1/post-revoke-calc",
        {
            "GET": {"post_revoke_calc_read", "post_revoke_calc_write"},
            "PATCH": {"post_revoke_calc_write"},
        },
    ),
    ("/api/v1/challenges", {"challenges"}),
    ("/api/v1/modules", {"modules"}),
    ("/api/v1/audiences", {"audiences"}),
    ("/api/v1/flags", {"challenges"}),
    ("/api/v1/hints", {"challenges"}),
    ("/api/v1/tags", {"challenges"}),
    ("/api/v1/topics", {"challenges"}),
    ("/api/v1/unlocks", {"challenges"}),
    ("/api/v1/solutions", {"challenges"}),
    (
        "/api/v1/submissions",
        {
            "GET": {"submissions_read"},
            "POST": {"submissions_write"},
            "PATCH": {"submissions_read", "submissions_write"},
            "DELETE": {"submissions_write"},
        },
    ),
    ("/api/v1/anti-cheat", {"anti_cheat"}),
    ("/api/v1/awards", {"awards"}),
    ("/api/v1/comments", {"comments", "challenges", "pages"}),
    ("/api/v1/files", {"files", "challenges", "pages"}),
    ("/api/v1/configs", {"config"}),
    ("/api/v1/announcer-bot", {"config"}),
    ("/api/v1/brackets", {"config", "users_write", "teams_write"}),
    ("/api/v1/exports", {"import_export"}),
    # Speedrun plugin admin API (the public /api/v1/speedrun/state is not listed)
    # Requires "config": it switches the game mode (clearing start/end/pause)
    # and drives the run.
    ("/api/v1/speedrun/admin", {"config"}),
]


def normalize_assistant_permissions(value):
    if value in (None, ""):
        return []

    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (TypeError, ValueError):
            value = [value]

    if not isinstance(value, (list, tuple, set)):
        return []

    permissions = []
    for permission in value:
        if permission in LEGACY_PERMISSION_EXPANSIONS:
            for expanded_permission in LEGACY_PERMISSION_EXPANSIONS[permission]:
                if expanded_permission not in permissions:
                    permissions.append(expanded_permission)
            continue

        if permission in ASSISTANT_PERMISSION_KEYS and permission not in permissions:
            permissions.append(permission)

    for permission in list(permissions):
        for implied_permission in ASSISTANT_PERMISSION_IMPLICATIONS.get(permission, []):
            if implied_permission not in permissions:
                permissions.append(implied_permission)

    return permissions


def serialize_assistant_permissions(value):
    permissions = normalize_assistant_permissions(value)
    if not permissions:
        return None
    return json.dumps(permissions)


def get_assistant_permission_definitions():
    return ASSISTANT_PERMISSION_DEFINITIONS


def user_is_full_admin(user):
    return bool(user and user.type == FULL_ADMIN_TYPE)


def user_is_assistant(user):
    return bool(user and user.type == ASSISTANT_TYPE)


def get_current_permission_user():
    if not has_request_context():
        return None

    user_id = session.get("id")
    if user_id:
        return Users.query.filter_by(id=user_id).first()
    return None


def user_has_assistant_permission(user, permission):
    if user_is_full_admin(user):
        return True
    if user_is_assistant(user):
        return permission in normalize_assistant_permissions(user.assistant_permissions)
    return False


def _path_matches(path, prefix):
    return path == prefix or path.startswith(prefix + "/")


def get_current_admin_permission_candidates():
    if not has_request_context():
        return set()

    endpoint = request.endpoint
    if endpoint in ADMIN_ENDPOINT_PERMISSIONS:
        return ADMIN_ENDPOINT_PERMISSIONS[endpoint]

    path = request.path
    for prefix, permissions in API_PATH_PERMISSIONS:
        if _path_matches(path, prefix):
            if isinstance(permissions, dict):
                return permissions.get(request.method, set())
            return permissions

    return set()


def user_can_access_current_admin_request(user):
    if user_is_full_admin(user):
        return True

    if not user_is_assistant(user):
        return False

    if has_request_context() and request.endpoint == "admin.view":
        return bool(normalize_assistant_permissions(user.assistant_permissions))

    candidates = get_current_admin_permission_candidates()
    if not candidates:
        return False

    user_permissions = set(normalize_assistant_permissions(user.assistant_permissions))
    return bool(user_permissions.intersection(candidates))


def current_user_can_access_admin_permission(permission):
    user = get_current_permission_user()
    return user_has_assistant_permission(user, permission)


def current_user_can_access_current_admin_request():
    return user_can_access_current_admin_request(get_current_permission_user())


def first_allowed_admin_endpoint(user):
    if user_is_full_admin(user):
        return "admin.statistics"

    permissions = normalize_assistant_permissions(
        getattr(user, "assistant_permissions", None)
    )
    for permission, endpoint in [
        ("statistics", "admin.statistics"),
        ("notifications", "admin.notifications"),
        ("tickets", "admin.tickets"),
        ("pages", "admin.pages_listing"),
        ("users_read", "admin.users_listing"),
        ("teams_read", "admin.teams_listing"),
        ("scoreboard", "admin.scoreboard_listing"),
        ("post_revoke_calc_read", "admin.post_revoke_calc"),
        ("challenges", "admin.challenges_listing"),
        ("modules", "admin.modules_listing"),
        ("audiences", "admin.audiences_listing"),
        ("submissions_read", "admin.submissions_listing"),
        ("anti_cheat", "admin.anti_cheat"),
        ("config", "admin.config"),
        ("import_export", "admin.import_ctf"),
    ]:
        if permission in permissions:
            return endpoint
    return None
