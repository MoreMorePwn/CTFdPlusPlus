"""Anti-cheat signals for submissions.

Detectors run after every recorded submission (see ``analyze_submission``) and
write ``AntiCheatEvents`` rows for admins to review. Enforcement (flag lockouts
and per-account challenge blocks) is checked by the challenge API before an
attempt is evaluated.

Honeypot flags, unique-flag sharing, flag lockouts, challenge blocks, the
device cookie and fast-solve bursts follow the design of the ctfd-warden plugin
(https://github.com/0xZyyz/ctfd-warden, Apache-2.0), reimplemented on top of
this fork's event store so everything is reviewed in one queue.
"""

import datetime
import json
import re
import secrets

from flask import current_app, has_request_context, request

from CTFd.models import (
    AntiCheatEvents,
    ChallengeFiles,
    Fails,
    Flags,
    Solves,
    SubmissionFiles,
    Submissions,
    Teams,
    Tracking,
    Users,
    db,
)
from CTFd.utils import get_config, set_config
from CTFd.utils.user import get_ip

RECENT_WINDOW = datetime.timedelta(hours=24)
FAST_AFTER_OPEN_SECONDS = 120
SHARED_WRONG_MIN_LENGTH = 8

DEVICE_COOKIE = "ctfd_device"
DEVICE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

# Admin-editable settings, stored in the config table.
HONEYPOTS_KEY = "anti_cheat_honeypot_flags"
UNIQUE_FLAG_CHALLENGES_KEY = "anti_cheat_unique_flag_challenges"
BLOCKS_KEY = "anti_cheat_challenge_blocks"
LOCKOUT_ENABLED_KEY = "anti_cheat_lockout_enabled"
LOCKOUT_KEYS = {
    "threshold": "anti_cheat_lockout_threshold",
    "window": "anti_cheat_lockout_window",
    "duration": "anti_cheat_lockout_duration",
}
LOCKOUT_DEFAULTS = {"threshold": 30, "window": 300, "duration": 600}
LOCKOUT_MINIMUMS = {"threshold": 5, "window": 30, "duration": 30}
FAST_SOLVE_KEYS = {
    "count": "anti_cheat_fast_solve_count",
    "seconds": "anti_cheat_fast_solve_seconds",
}
FAST_SOLVE_DEFAULTS = {"count": 3, "seconds": 120}
FAST_SOLVE_IGNORED_KEY = "anti_cheat_fast_solve_ignored"

# Self-identifying AI agents and automation clients, matched against the
# lowercased User-Agent of a submission. These are hints: headers are trivial
# to change and scripts are normal CTF tools.
AI_CLIENTS = [
    ("chatgpt-user", "ChatGPT agent"),
    ("oai-searchbot", "OpenAI SearchBot"),
    ("gptbot", "GPTBot"),
    ("claude-user", "Claude"),
    ("claude-web", "Claude"),
    ("claudebot", "ClaudeBot"),
    ("perplexity", "Perplexity"),
    ("google-extended", "Gemini"),
    ("googleagent", "Google agent"),
    ("copilot", "Copilot"),
    ("cursor/", "Cursor"),
    ("browser-use", "browser-use"),
    ("manus", "Manus"),
    ("devin", "Devin"),
    ("deepseek", "DeepSeek"),
]
AUTOMATION_CLIENTS = [
    ("python-requests", "python-requests"),
    ("python-urllib", "Python urllib"),
    ("python-httpx", "httpx"),
    ("aiohttp", "aiohttp"),
    ("curl/", "curl"),
    ("wget/", "wget"),
    ("go-http-client", "Go net/http"),
    ("node-fetch", "node-fetch"),
    ("axios/", "axios"),
    ("undici", "Node undici"),
    ("okhttp", "okhttp"),
    ("java/", "Java"),
    ("libwww-perl", "Perl"),
    ("headlesschrome", "Headless Chrome"),
    ("phantomjs", "PhantomJS"),
    ("selenium", "Selenium"),
    ("playwright", "Playwright"),
    ("puppeteer", "Puppeteer"),
    ("postmanruntime", "Postman"),
    ("insomnia", "Insomnia"),
    ("httpie", "HTTPie"),
]


# --------------------------------------------------------------------------
# Request metadata
# --------------------------------------------------------------------------


def get_user_agent(req=None):
    if req is None:
        if not has_request_context():
            return None
        req = request

    user_agent = req.headers.get("User-Agent", "").strip()
    if not user_agent:
        return None
    return user_agent[:512]


def _valid_device_id(value):
    return bool(value) and re.fullmatch(r"[0-9a-f]{32}", value) is not None


def get_device_id(req=None):
    if req is None:
        if not has_request_context():
            return None
        req = request
    value = req.cookies.get(DEVICE_COOKIE, "")
    return value if _valid_device_id(value) else None


def get_browser_fingerprint(req=None):
    """Browser identity for a request.

    Uses the localStorage fingerprint that the core challenge UI posts with
    each attempt, and falls back to the HttpOnly device cookie, which every
    request carries no matter which theme is active.
    """
    if req is None:
        if not has_request_context():
            return None
        req = request

    fingerprint = (
        req.headers.get("X-CTFd-Browser-Fingerprint")
        or req.headers.get("X-Browser-Fingerprint")
        or ""
    )
    if not fingerprint:
        data = req.form
        if not data:
            data = req.get_json(silent=True) or {}
        fingerprint = data.get("browser_fingerprint", "")

    fingerprint = str(fingerprint).strip()
    if not fingerprint:
        device_id = get_device_id(req)
        return "device:" + device_id if device_id else None
    return fingerprint[:128]


def ensure_device_cookie(response):
    """after_request hook: give every browser a random device id."""
    try:
        if not has_request_context() or get_device_id(request):
            return response
        if request.path.startswith(("/themes/", "/static/", "/files/")):
            return response
        if request.headers.get("Authorization"):
            return response
        response.set_cookie(
            DEVICE_COOKIE,
            secrets.token_hex(16),
            max_age=DEVICE_COOKIE_MAX_AGE,
            httponly=True,
            samesite="Lax",
            secure=request.is_secure,
            path=request.script_root or "/",
        )
    except Exception:
        current_app.logger.exception("Anti-cheat device cookie failed")
    return response


def classify_user_agent(user_agent):
    """Return (kind, label) for a self-identifying AI or automation client."""
    if not user_agent:
        return "automation", "no User-Agent"
    ua = user_agent.lower()
    for needle, label in AI_CLIENTS:
        if needle in ua:
            return "ai", label
    for needle, label in AUTOMATION_CLIENTS:
        if needle in ua:
            return "automation", label
    return None


# --------------------------------------------------------------------------
# Settings
# --------------------------------------------------------------------------


def _load_json(key, default):
    try:
        value = json.loads(get_config(key) or "null")
    except (TypeError, ValueError):
        return default
    return value if isinstance(value, type(default)) else default


def _int_setting(key, default, minimum):
    try:
        value = int(get_config(key) or default)
    except (TypeError, ValueError):
        value = default
    return max(minimum, value)


def honeypot_flags():
    out = []
    for item in _load_json(HONEYPOTS_KEY, []):
        if not isinstance(item, dict) or not isinstance(item.get("flag"), str):
            continue
        challenge_id = item.get("challenge_id")
        out.append(
            {
                "id": int(item.get("id") or 0),
                "flag": item["flag"],
                "challenge_id": challenge_id if isinstance(challenge_id, int) else None,
                "note": str(item.get("note") or ""),
            }
        )
    return out


def add_honeypot_flag(flag, challenge_id=None, note=""):
    flag = (flag or "").strip()[:255]
    items = honeypot_flags()
    if not flag or any(
        i["flag"] == flag and i["challenge_id"] == challenge_id for i in items
    ):
        return False
    items.append(
        {
            "id": max((i["id"] for i in items), default=0) + 1,
            "flag": flag,
            "challenge_id": challenge_id,
            "note": (note or "").strip()[:200],
        }
    )
    set_config(HONEYPOTS_KEY, json.dumps(items))
    return True


def remove_honeypot_flag(honeypot_id):
    items = [i for i in honeypot_flags() if i["id"] != honeypot_id]
    set_config(HONEYPOTS_KEY, json.dumps(items))


def match_honeypot(flag, challenge_id):
    flag = (flag or "").strip()
    if not flag:
        return None
    for item in honeypot_flags():
        if item["flag"] == flag and item["challenge_id"] in (None, challenge_id):
            return item
    return None


def manual_unique_flag_challenges():
    """Challenges an admin ticked as unique-flag in the settings page."""
    return {int(c) for c in _load_json(UNIQUE_FLAG_CHALLENGES_KEY, []) if str(c).isdigit()}


def hmac_flag_challenges():
    """Challenges with an hmac flag: every account has its own flag by construction."""
    rows = db.session.query(Flags.challenge_id).filter(Flags.type == "hmac").distinct()
    return {cid for (cid,) in rows if cid is not None}


def unique_flag_challenges():
    return manual_unique_flag_challenges() | hmac_flag_challenges()


def set_unique_flag_challenges(challenge_ids):
    set_config(
        UNIQUE_FLAG_CHALLENGES_KEY, json.dumps(sorted({int(c) for c in challenge_ids}))
    )


def lockout_enabled():
    value = get_config(LOCKOUT_ENABLED_KEY)
    if value is None or value == "":
        return True
    return str(value).lower() in ("1", "true", "on", "yes")


def lockout_settings():
    return {
        name: _int_setting(key, LOCKOUT_DEFAULTS[name], LOCKOUT_MINIMUMS[name])
        for name, key in LOCKOUT_KEYS.items()
    }


def save_lockout_settings(enabled, values):
    set_config(LOCKOUT_ENABLED_KEY, "1" if enabled else "0")
    for name, value in values.items():
        if value is not None:
            set_config(LOCKOUT_KEYS[name], str(max(LOCKOUT_MINIMUMS[name], int(value))))


def fast_solve_settings():
    return {
        "count": _int_setting(FAST_SOLVE_KEYS["count"], FAST_SOLVE_DEFAULTS["count"], 2),
        "seconds": _int_setting(
            FAST_SOLVE_KEYS["seconds"], FAST_SOLVE_DEFAULTS["seconds"], 10
        ),
        "ignored": {
            int(c) for c in _load_json(FAST_SOLVE_IGNORED_KEY, []) if str(c).isdigit()
        },
    }


def save_fast_solve_settings(count, seconds, ignored):
    if count is not None:
        set_config(FAST_SOLVE_KEYS["count"], str(max(2, int(count))))
    if seconds is not None:
        set_config(FAST_SOLVE_KEYS["seconds"], str(max(10, int(seconds))))
    set_config(FAST_SOLVE_IGNORED_KEY, json.dumps(sorted({int(c) for c in ignored})))


# --------------------------------------------------------------------------
# Accounts
# --------------------------------------------------------------------------


def _teams_mode():
    return get_config("user_mode") == "teams"


def _is_team_account(submission):
    return _teams_mode() and submission.team_id is not None


def _account_label(submission):
    if _is_team_account(submission):
        return "team", submission.team_id
    return "user", submission.user_id


def _account_id(submission):
    return _account_label(submission)[1]


def _same_account(query, model, submission):
    if _is_team_account(submission):
        return query.filter(model.team_id == submission.team_id)
    return query.filter(model.user_id == submission.user_id)


def _different_account(query, model, submission):
    if _is_team_account(submission):
        return query.filter(model.team_id != submission.team_id)
    return query.filter(model.user_id != submission.user_id)


def _same_account_submission(other, submission):
    if _is_team_account(submission):
        return other.team_id == submission.team_id
    return other.user_id == submission.user_id


def _account_user_ids(submission):
    if _is_team_account(submission) and submission.team:
        member_ids = [member.id for member in submission.team.members]
        return member_ids or [submission.user_id]
    return [submission.user_id]


def _events_for_account(query, account_id):
    if _teams_mode():
        return query.filter(AntiCheatEvents.team_id == account_id)
    return query.filter(AntiCheatEvents.user_id == account_id)


def _submission_time(submission):
    return submission.date or datetime.datetime.utcnow()


def _safe_details(value):
    if value is None:
        return ""
    value = str(value)
    if len(value) > 1000:
        return value[:997] + "..."
    return value


# --------------------------------------------------------------------------
# Events
# --------------------------------------------------------------------------


def record_event(
    event_type,
    severity,
    submission=None,
    details=None,
    user_id=None,
    team_id=None,
    challenge_id=None,
    submission_id=None,
    ip=None,
    user_agent=None,
    browser_fingerprint=None,
    commit=True,
):
    details = _safe_details(details)
    if submission is not None:
        user_id = submission.user_id
        team_id = submission.team_id
        challenge_id = submission.challenge_id
        submission_id = submission.id
        ip = submission.ip
        user_agent = submission.user_agent
        browser_fingerprint = submission.browser_fingerprint

    existing = AntiCheatEvents.query.filter_by(
        type=event_type,
        user_id=user_id,
        team_id=team_id,
        challenge_id=challenge_id,
        submission_id=submission_id,
    ).filter(AntiCheatEvents.details == details).first()
    if existing:
        return existing

    event = AntiCheatEvents(
        type=event_type,
        severity=severity,
        details=details,
        user_id=user_id,
        team_id=team_id,
        challenge_id=challenge_id,
        submission_id=submission_id,
        ip=ip,
        user_agent=user_agent,
        browser_fingerprint=browser_fingerprint,
    )
    db.session.add(event)
    if commit:
        db.session.commit()
    return event


def _record(submission, event_type, severity, details):
    return record_event(
        event_type=event_type,
        severity=severity,
        submission=submission,
        details=details,
        commit=False,
    )


# --------------------------------------------------------------------------
# Detectors
# --------------------------------------------------------------------------


def _detect_honeypot(submission):
    item = match_honeypot(submission.provided, submission.challenge_id)
    if item is None:
        return
    where = " (planted: {})".format(item["note"]) if item["note"] else ""
    _record(
        submission,
        "honeypot_flag",
        "high",
        "Submitted decoy flag {}{}.".format(item["flag"], where),
    )


def _detect_flag_sharing(submission):
    """Same flag on a unique-flag challenge as another account's correct solve."""
    if submission.challenge_id not in unique_flag_challenges():
        return
    flag = (submission.provided or "").strip()
    if not flag:
        return
    first = (
        _different_account(Solves.query, Solves, submission)
        .filter(Solves.challenge_id == submission.challenge_id)
        .filter(Solves.provided == flag)
        .filter(Solves.date <= _submission_time(submission))
        .order_by(Solves.date.asc())
        .first()
    )
    if first is None:
        _detect_hmac_flag_owner(submission, flag)
        return
    account_type, account_id = _account_label(first)
    _record(
        submission,
        "flag_sharing",
        "high",
        "Unique flag first solved by {} {} in submission {}; this submission was {}.".format(
            account_type, account_id, first.id, submission.type
        ),
    )


def _hmac_suffix_owner(secret, suffix, exclude_id):
    from CTFd.plugins.flags import hmac_flag_suffix

    model = Teams if _teams_mode() else Users
    for (account_id,) in db.session.query(model.id):
        if account_id != exclude_id and hmac_flag_suffix(secret, account_id) == suffix:
            return account_id
    return None


def _detect_hmac_flag_owner(submission, flag):
    """A wrong submission that is another account's hmac flag was shared with this
    account, even if the owner never submitted it themselves."""
    if submission.type == "correct":
        return
    from CTFd.plugins.flags import hmac_flag_is_valid, hmac_flag_suffix_of

    own_type, own_id = _account_label(submission)
    hmac_flags = Flags.query.filter_by(
        challenge_id=submission.challenge_id, type="hmac"
    ).all()
    for hmac_flag in hmac_flags:
        if not hmac_flag_is_valid(hmac_flag.content, hmac_flag.data):
            continue
        suffix = hmac_flag_suffix_of(hmac_flag.content, flag)
        if suffix is None:
            continue
        owner_id = _hmac_suffix_owner(hmac_flag.data, suffix, own_id)
        if owner_id is None:
            continue
        owner_type = "team" if _teams_mode() else "user"
        _record(
            submission,
            "flag_sharing",
            "high",
            "Submitted the HMAC flag of {} {}; it is only valid for that {} "
            "(submitted by {} {}).".format(
                owner_type, owner_id, owner_type, own_type, own_id
            ),
        )
        return


def _detect_ai_source_reuse(submission):
    sources = set(submission.ai_sources)
    if not sources:
        return

    matches = []
    candidates = (
        Submissions.query.filter(Submissions.id != submission.id)
        .filter(Submissions.ai_source.isnot(None))
        .order_by(Submissions.date.desc())
        .limit(500)
        .all()
    )
    for candidate in candidates:
        if _same_account_submission(candidate, submission):
            continue
        overlap = sorted(sources.intersection(candidate.ai_sources))
        if overlap:
            account_type, account_id = _account_label(candidate)
            matches.append(
                "{} {} submission {}: {}".format(
                    account_type,
                    account_id,
                    candidate.id,
                    ", ".join(overlap[:3]),
                )
            )

    if matches:
        _record(
            submission,
            "ai_source_reuse",
            "medium",
            "AI Source was also submitted by {}".format("; ".join(matches[:5])),
        )


def _detect_solver_reuse(submission):
    solver_files = list(submission.solver_files or [])
    if not solver_files:
        return

    matches = []
    for solver_file in solver_files:
        if not solver_file.sha1sum:
            continue
        reused_files = (
            SubmissionFiles.query.join(
                Submissions, SubmissionFiles.submission_id == Submissions.id
            )
            .filter(SubmissionFiles.sha1sum == solver_file.sha1sum)
            .filter(SubmissionFiles.submission_id != submission.id)
            .order_by(Submissions.date.desc())
            .limit(20)
            .all()
        )
        for reused_file in reused_files:
            other = reused_file.submission
            if other is None or _same_account_submission(other, submission):
                continue
            account_type, account_id = _account_label(other)
            matches.append(
                "{} {} submission {} file {}".format(
                    account_type, account_id, other.id, reused_file.id
                )
            )

    if matches:
        _record(
            submission,
            "solver_file_reuse",
            "high",
            "Solver file hash was also submitted by {}".format("; ".join(matches[:5])),
        )


def _detect_solve_timing(submission):
    """Low-severity context: solves with no recorded open/download, or very fast ones.

    Players using the API, CLI tools or a teammate's files trip these
    legitimately, so they only add context to an account's page.
    """
    if submission.type != "correct":
        return
    if submission.challenge_id in fast_solve_settings()["ignored"]:
        return

    solved_at = _submission_time(submission)
    user_ids = _account_user_ids(submission)

    open_track = (
        Tracking.query.filter_by(type="challenges.open", target=submission.challenge_id)
        .filter(Tracking.user_id.in_(user_ids))
        .filter(Tracking.date <= solved_at)
        .order_by(Tracking.date.asc())
        .first()
    )
    if open_track is None:
        _record(
            submission,
            "solve_without_open",
            "low",
            "Solved without a recorded challenge open event for this account.",
        )
    else:
        elapsed = (solved_at - open_track.date).total_seconds()
        if elapsed <= FAST_AFTER_OPEN_SECONDS:
            _record(
                submission,
                "fast_solve_after_open",
                "low",
                "Solved {:.1f}s after the first recorded challenge open.".format(elapsed),
            )

    file_ids = [
        file_id
        for (file_id,) in ChallengeFiles.query.with_entities(ChallengeFiles.id)
        .filter_by(challenge_id=submission.challenge_id)
        .all()
    ]
    if not file_ids:
        return

    download_track = (
        Tracking.query.filter_by(type="files.download")
        .filter(Tracking.target.in_(file_ids))
        .filter(Tracking.user_id.in_(user_ids))
        .filter(Tracking.date <= solved_at)
        .first()
    )
    if download_track is None:
        _record(
            submission,
            "solve_without_download",
            "low",
            "Solved a challenge with files without a recorded file download.",
        )


def _detect_shared_wrong_answer(submission):
    if submission.type != "incorrect":
        return
    provided = (submission.provided or "").strip()
    # Short guesses ("admin", "flag{}") are shared by coincidence.
    if len(provided) < SHARED_WRONG_MIN_LENGTH:
        return
    if match_honeypot(provided, submission.challenge_id):
        return

    shared_wrong = (
        _different_account(Fails.query, Fails, submission)
        .filter(Fails.challenge_id == submission.challenge_id)
        .filter(Fails.provided == provided)
        .order_by(Fails.date.desc())
        .first()
    )
    if shared_wrong:
        account_type, account_id = _account_label(shared_wrong)
        _record(
            submission,
            "shared_wrong_answer",
            "medium",
            "Same wrong answer was also submitted by {} {} in submission {}.".format(
                account_type, account_id, shared_wrong.id
            ),
        )


def _detect_shared_device(submission):
    if not submission.browser_fingerprint:
        return
    since = _submission_time(submission) - RECENT_WINDOW
    shared_browser = (
        _different_account(Submissions.query, Submissions, submission)
        .filter(Submissions.browser_fingerprint == submission.browser_fingerprint)
        .filter(Submissions.date >= since)
        .order_by(Submissions.date.desc())
        .first()
    )
    if shared_browser:
        account_type, account_id = _account_label(shared_browser)
        _record(
            submission,
            "shared_browser_fingerprint",
            "medium",
            "Browser/device was also used by {} {} in submission {}.".format(
                account_type, account_id, shared_browser.id
            ),
        )


def _detect_automation_client(submission):
    found = classify_user_agent(submission.user_agent)
    if found is None:
        return
    kind, label = found
    event_type = "ai_agent_client" if kind == "ai" else "automation_client"
    details = "Submitted with a self-identified {} client: {}.".format(
        "AI agent" if kind == "ai" else "automation", label
    )
    # One event per account and client, not one per submission.
    existing = _events_for_account(
        AntiCheatEvents.query.filter_by(type=event_type, details=details),
        _account_id(submission),
    ).first()
    if existing is None:
        _record(submission, event_type, "low", details)


# --------------------------------------------------------------------------
# Enforcement: flag lockouts and challenge blocks
# --------------------------------------------------------------------------


def active_lockout(account_id, challenge_id, now=None):
    """Return the unreviewed lockout event still in force, if any.

    Marking a lockout event as reviewed lifts it.
    """
    if not lockout_enabled() or account_id is None:
        return None
    now = now or datetime.datetime.utcnow()
    since = now - datetime.timedelta(seconds=lockout_settings()["duration"])
    return (
        _events_for_account(
            AntiCheatEvents.query.filter_by(
                type="flag_lockout", challenge_id=challenge_id, reviewed=False
            ),
            account_id,
        )
        .filter(AntiCheatEvents.created >= since)
        .order_by(AntiCheatEvents.created.desc())
        .first()
    )


def lockout_remaining_seconds(event, now=None):
    now = now or datetime.datetime.utcnow()
    ends = event.created + datetime.timedelta(seconds=lockout_settings()["duration"])
    return max(0, int((ends - now).total_seconds()))


def _detect_lockout(submission):
    if submission.type != "incorrect" or not lockout_enabled():
        return
    settings = lockout_settings()
    now = _submission_time(submission)
    since = now - datetime.timedelta(seconds=settings["window"])

    # Only count wrong flags since the previous lockout on this challenge, so
    # an expired lockout does not immediately re-trigger.
    previous = (
        _events_for_account(
            AntiCheatEvents.query.filter_by(
                type="flag_lockout", challenge_id=submission.challenge_id
            ),
            _account_id(submission),
        )
        .order_by(AntiCheatEvents.created.desc())
        .first()
    )
    if previous is not None and previous.created > since:
        since = previous.created

    wrong = (
        _same_account(Fails.query, Fails, submission)
        .filter(Fails.challenge_id == submission.challenge_id)
        .filter(Fails.date > since)
        .count()
    )
    if wrong >= settings["threshold"]:
        record_event(
            event_type="flag_lockout",
            severity="medium",
            submission=submission,
            details="Locked out for {}s after {} wrong flags in {}s.".format(
                settings["duration"], wrong, settings["window"]
            ),
            commit=False,
        )


def challenge_blocks():
    out = []
    for item in _load_json(BLOCKS_KEY, []):
        try:
            out.append(
                {
                    "challenge_id": int(item["challenge_id"]),
                    "account_id": int(item["account_id"]),
                    "note": str(item.get("note") or ""),
                }
            )
        except (KeyError, TypeError, ValueError):
            continue
    return out


def blocked_challenge_ids(account_id):
    if account_id is None:
        return set()
    return {b["challenge_id"] for b in challenge_blocks() if b["account_id"] == account_id}


def is_challenge_blocked(account_id, challenge_id):
    return challenge_id in blocked_challenge_ids(account_id)


def add_challenge_block(challenge_id, account_id, note=""):
    blocks = challenge_blocks()
    if any(
        b["challenge_id"] == challenge_id and b["account_id"] == account_id
        for b in blocks
    ):
        return False
    blocks.append(
        {"challenge_id": challenge_id, "account_id": account_id, "note": note[:200]}
    )
    set_config(BLOCKS_KEY, json.dumps(blocks))
    return True


def remove_challenge_block(challenge_id, account_id):
    blocks = [
        b
        for b in challenge_blocks()
        if not (b["challenge_id"] == challenge_id and b["account_id"] == account_id)
    ]
    set_config(BLOCKS_KEY, json.dumps(blocks))


# --------------------------------------------------------------------------
# Reports
# --------------------------------------------------------------------------


def fast_solve_bursts(user_ids=None):
    """Players who solved `count` challenges within `seconds`, from Solves.

    Computed on demand, so it also works on finished events and needs no
    stored events.
    """
    settings = fast_solve_settings()
    count, seconds = settings["count"], settings["seconds"]
    query = Solves.query.order_by(Solves.user_id.asc(), Solves.date.asc())
    if settings["ignored"]:
        query = query.filter(Solves.challenge_id.notin_(settings["ignored"]))
    if user_ids is not None:
        query = query.filter(Solves.user_id.in_(list(user_ids)))

    by_user = {}
    for solve in query.all():
        by_user.setdefault(solve.user_id, []).append(solve)

    window = datetime.timedelta(seconds=seconds)
    bursts = []
    for user_id, solves in by_user.items():
        i = 0
        while i < len(solves):
            j = i
            while j + 1 < len(solves) and solves[j + 1].date - solves[i].date <= window:
                j += 1
            if j - i + 1 >= count:
                group = solves[i : j + 1]
                bursts.append(
                    {
                        "user_id": user_id,
                        "team_id": group[0].team_id,
                        "solves": group,
                        "start": group[0].date,
                        "end": group[-1].date,
                        "seconds": int((group[-1].date - group[0].date).total_seconds()),
                    }
                )
                i = j + 1
            else:
                i += 1
    bursts.sort(key=lambda b: b["start"], reverse=True)
    return bursts


# --------------------------------------------------------------------------
# Entry points
# --------------------------------------------------------------------------


# Extra detectors registered by plugins (see register_submission_detector).
# Each is called with the submission inside analyze_submission's transaction
# and should record events with ``record_event(..., commit=False)``.
SUBMISSION_DETECTORS = {}


def register_submission_detector(name, detector):
    SUBMISSION_DETECTORS[name] = detector


# Plugins can switch off a built-in detector for the current app, e.g. a game
# format where fast solves are expected. ``fn(detector_name, submission)``
# returns True to skip. Stored per app so test apps never share them.
DETECTOR_SUPPRESSORS_KEY = "ctfd_anti_cheat_detector_suppressors"


def register_detector_suppressor(fn, app=None):
    app = app or current_app._get_current_object()
    suppressors = app.extensions.setdefault(DETECTOR_SUPPRESSORS_KEY, [])
    if fn not in suppressors:
        suppressors.append(fn)


def _detector_suppressed(name, submission):
    for fn in current_app.extensions.get(DETECTOR_SUPPRESSORS_KEY, []):
        try:
            if fn(name, submission):
                return True
        except Exception:
            current_app.logger.exception("Anti-cheat suppressor %r failed", fn)
    return False


def analyze_submission(submission):
    try:
        db.session.add(submission)
        _detect_honeypot(submission)
        _detect_flag_sharing(submission)
        _detect_ai_source_reuse(submission)
        _detect_solver_reuse(submission)
        if not _detector_suppressed("solve_timing", submission):
            _detect_solve_timing(submission)
        _detect_shared_wrong_answer(submission)
        _detect_shared_device(submission)
        _detect_automation_client(submission)
        _detect_lockout(submission)
        for name, detector in list(SUBMISSION_DETECTORS.items()):
            try:
                detector(submission)
            except Exception:
                current_app.logger.exception("Anti-cheat detector %s failed", name)
        db.session.commit()
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Anti-cheat analysis failed")


def track_challenge_file_download(file_obj, user=None, req=None):
    if user is None or getattr(user, "type", None) in ("admin", "assistant"):
        return

    try:
        event = Tracking(
            type="files.download",
            ip=get_ip(req=req),
            user_agent=get_user_agent(req=req),
            browser_fingerprint=get_browser_fingerprint(req=req),
            user_id=user.id,
            target=file_obj.id,
        )
        db.session.add(event)
        db.session.commit()
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Anti-cheat file download tracking failed")
