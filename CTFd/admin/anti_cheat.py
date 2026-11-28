import datetime
from urllib.parse import urlsplit

from flask import jsonify, redirect, render_template, request, url_for
from sqlalchemy import func

from CTFd.admin import admin
from CTFd.models import AntiCheatEvents, Challenges, Teams, Users, db
from CTFd.utils import anti_cheat as anti_cheat_utils
from CTFd.utils import get_config
from CTFd.utils.decorators import admins_only
from CTFd.utils.user import get_current_user
from CTFd.utils.validators import is_safe_url


def _parse_reviewed(value):
    if value == "open":
        return False
    if value == "reviewed":
        return True
    return None


def _filtered_events():
    query = AntiCheatEvents.query

    event_type = request.args.get("type")
    if event_type:
        query = query.filter(AntiCheatEvents.type == event_type)

    severity = request.args.get("severity")
    if severity:
        query = query.filter(AntiCheatEvents.severity == severity)

    reviewed = _parse_reviewed(request.args.get("reviewed"))
    if reviewed is not None:
        query = query.filter(AntiCheatEvents.reviewed == reviewed)

    return query


@admin.route("/admin/anti-cheat", methods=["GET"])
@admins_only
def anti_cheat():
    page = abs(request.args.get("page", 1, type=int))

    base_query = AntiCheatEvents.query
    events = (
        _filtered_events()
        .order_by(AntiCheatEvents.created.desc())
        .paginate(page=page, per_page=50, error_out=False)
    )

    event_types = [
        event_type
        for (event_type,) in db.session.query(AntiCheatEvents.type)
        .distinct()
        .order_by(AntiCheatEvents.type.asc())
        .all()
    ]

    args = dict(request.args)
    args.pop("page", 1)

    return render_template(
        "admin/anti_cheat.html",
        events=events,
        event_types=event_types,
        selected_type=request.args.get("type", ""),
        selected_severity=request.args.get("severity", ""),
        selected_reviewed=request.args.get("reviewed", ""),
        total_count=base_query.count(),
        open_count=base_query.filter_by(reviewed=False).count(),
        high_count=base_query.filter_by(severity="high", reviewed=False).count(),
        medium_count=base_query.filter_by(severity="medium", reviewed=False).count(),
        prev_page=url_for(request.endpoint, page=events.prev_num, **args),
        next_page=url_for(request.endpoint, page=events.next_num, **args),
    )


def _review_next_url(event_id):
    """Where the no-JS review fallback should land: the page it came from.

    Only same-site anti-cheat admin paths are accepted (``next`` first, then the
    Referer), so the parameter can never be used as an open redirect.
    """
    anti_cheat_path = url_for("admin.anti_cheat")
    for candidate in (request.form.get("next"), request.referrer):
        if not candidate:
            continue
        if not is_safe_url(candidate):
            continue
        parts = urlsplit(candidate)
        if parts.netloc and parts.netloc != urlsplit(request.host_url).netloc:
            continue
        path = parts.path or ""
        if path.startswith("//") or ".." in path or not (
            path == anti_cheat_path or path.startswith(anti_cheat_path + "/")
        ):
            continue
        target = path + ("?" + parts.query if parts.query else "")
        return "{}#ac-event-{}".format(target, event_id)
    return "{}#ac-event-{}".format(anti_cheat_path, event_id)


def _wants_json():
    best = request.accept_mimetypes.best_match(["text/html", "application/json"])
    return best == "application/json"


def _review_stats(event):
    """Counts the review UIs refresh after a toggle, without a page load."""
    base = AntiCheatEvents.query
    stats = {
        "total": base.count(),
        "open": base.filter_by(reviewed=False).count(),
        "high": base.filter_by(severity="high", reviewed=False).count(),
        "medium": base.filter_by(severity="medium", reviewed=False).count(),
    }
    column = _event_account_column()
    account_id = event.team_id if _teams_mode() else event.user_id
    account = None
    if account_id is not None:
        account_events = AntiCheatEvents.query.filter(column == account_id)
        account = {
            "id": account_id,
            "total": account_events.count(),
            "open": account_events.filter(
                AntiCheatEvents.reviewed.is_(False)
            ).count(),
        }
    return stats, account


@admin.route("/admin/anti-cheat/<int:event_id>/review", methods=["POST"])
@admins_only
def anti_cheat_review(event_id):
    event = AntiCheatEvents.query.filter_by(id=event_id).first_or_404()
    reviewed = request.form.get("reviewed", "").lower() in ("true", "1", "on")
    user = get_current_user()

    event.reviewed = reviewed
    if reviewed:
        event.reviewer_id = user.id if user else None
        event.reviewed_at = datetime.datetime.utcnow()
    else:
        event.reviewer_id = None
        event.reviewed_at = None
    db.session.commit()

    if _wants_json():
        stats, account = _review_stats(event)
        return jsonify(
            {
                "success": True,
                "data": {
                    "id": event.id,
                    "reviewed": event.reviewed,
                    "reviewed_at": event.reviewed_at.isoformat() + "Z"
                    if event.reviewed_at
                    else None,
                    "stats": stats,
                    "account": account,
                },
            }
        )

    return redirect(_review_next_url(event.id))


# --------------------------------------------------------------------------
# Settings, account roll-up and reports
# --------------------------------------------------------------------------

SEVERITY_WEIGHT = {"high": 5, "medium": 2, "low": 1}


def _form_int(name):
    try:
        return int(request.form.get(name, ""))
    except (TypeError, ValueError):
        return None


def _teams_mode():
    return get_config("user_mode") == "teams"


def _account_model():
    return Teams if _teams_mode() else Users


def _event_account_column():
    return AntiCheatEvents.team_id if _teams_mode() else AntiCheatEvents.user_id


@admin.route("/admin/anti-cheat/settings", methods=["GET", "POST"])
@admins_only
def anti_cheat_settings():
    if request.method == "POST":
        action = request.form.get("action")
        if action == "honeypot-add":
            anti_cheat_utils.add_honeypot_flag(
                request.form.get("flag"),
                _form_int("challenge_id"),
                request.form.get("note", ""),
            )
        elif action == "honeypot-remove":
            anti_cheat_utils.remove_honeypot_flag(_form_int("id"))
        elif action == "unique-flags":
            anti_cheat_utils.set_unique_flag_challenges(
                int(c) for c in request.form.getlist("challenge_id") if c.isdigit()
            )
        elif action == "lockout":
            anti_cheat_utils.save_lockout_settings(
                request.form.get("enabled") == "on",
                {
                    name: _form_int(name)
                    for name in anti_cheat_utils.LOCKOUT_DEFAULTS
                },
            )
        elif action == "fast-solves":
            anti_cheat_utils.save_fast_solve_settings(
                _form_int("count"),
                _form_int("seconds"),
                [int(c) for c in request.form.getlist("ignored") if c.isdigit()],
            )
        return redirect(url_for("admin.anti_cheat_settings"))

    challenges = Challenges.query.order_by(
        Challenges.category.asc(), Challenges.name.asc()
    ).all()
    honeypot_hits = (
        AntiCheatEvents.query.filter_by(type="honeypot_flag")
        .order_by(AntiCheatEvents.created.desc())
        .limit(100)
        .all()
    )
    return render_template(
        "admin/anti_cheat_settings.html",
        challenges=challenges,
        challenge_names={c.id: c.name for c in challenges},
        honeypots=anti_cheat_utils.honeypot_flags(),
        honeypot_hits=honeypot_hits,
        unique_flags=anti_cheat_utils.manual_unique_flag_challenges(),
        hmac_flags=anti_cheat_utils.hmac_flag_challenges(),
        lockout_enabled=anti_cheat_utils.lockout_enabled(),
        lockout=anti_cheat_utils.lockout_settings(),
        fast=anti_cheat_utils.fast_solve_settings(),
    )


def account_ranking():
    """Accounts with anti-cheat events, most suspicious first.

    Only open (unreviewed) events are findings: they make up the severity
    counts, the score and the order. Reviewed events are only reported as a
    separate ``reviewed`` count, so reviewing an account's events moves it down.
    """
    column = _event_account_column()
    rows = (
        db.session.query(
            column,
            AntiCheatEvents.severity,
            AntiCheatEvents.reviewed,
            func.count(AntiCheatEvents.id),
        )
        .filter(column.isnot(None))
        .group_by(column, AntiCheatEvents.severity, AntiCheatEvents.reviewed)
        .all()
    )
    stats = {}
    for account_id, severity, reviewed, count in rows:
        entry = stats.setdefault(
            account_id,
            {
                "high": 0,
                "medium": 0,
                "low": 0,
                "open": 0,
                "reviewed": 0,
                "total": 0,
                "score": 0,
            },
        )
        entry["total"] += count
        if reviewed:
            entry["reviewed"] += count
            continue
        entry["open"] += count
        entry[severity] = entry.get(severity, 0) + count
        entry["score"] += SEVERITY_WEIGHT.get(severity, 1) * count

    open_types = {}
    reviewed_types = {}
    for account_id, event_type, reviewed in (
        db.session.query(column, AntiCheatEvents.type, AntiCheatEvents.reviewed)
        .filter(column.isnot(None))
        .distinct()
        .all()
    ):
        target = reviewed_types if reviewed else open_types
        target.setdefault(account_id, set()).add(event_type)

    model = _account_model()
    names = {
        a.id: a.name
        for a in model.query.filter(model.id.in_(list(stats))).all()
    } if stats else {}

    accounts = []
    for account_id, entry in stats.items():
        types = open_types.get(account_id, set())
        accounts.append(
            dict(
                id=account_id,
                name=names.get(account_id, "#{}".format(account_id)),
                types=sorted(types),
                reviewed_types=sorted(reviewed_types.get(account_id, set()) - types),
                **entry,
            )
        )
    accounts.sort(
        key=lambda a: (
            -a["score"],
            -a["high"],
            -a["medium"],
            -a["open"],
            a["name"].lower(),
        )
    )
    return accounts


@admin.route("/admin/anti-cheat/accounts", methods=["GET"])
@admins_only
def anti_cheat_accounts():
    return render_template(
        "admin/anti_cheat_accounts.html",
        accounts=account_ranking(),
        teams_mode=_teams_mode(),
    )


@admin.route("/admin/anti-cheat/accounts/<int:account_id>", methods=["GET", "POST"])
@admins_only
def anti_cheat_account(account_id):
    model = _account_model()
    account = model.query.filter_by(id=account_id).first_or_404()

    if request.method == "POST":
        action = request.form.get("action")
        challenge_id = _form_int("challenge_id")
        if action == "block" and challenge_id:
            if Challenges.query.filter_by(id=challenge_id).first():
                anti_cheat_utils.add_challenge_block(
                    challenge_id, account_id, request.form.get("note", "")
                )
        elif action == "unblock" and challenge_id:
            anti_cheat_utils.remove_challenge_block(challenge_id, account_id)
        elif action == "lift-lockout":
            event = AntiCheatEvents.query.filter_by(
                id=_form_int("event_id"), type="flag_lockout"
            ).first()
            if event is not None:
                user = get_current_user()
                event.reviewed = True
                event.reviewer_id = user.id if user else None
                event.reviewed_at = datetime.datetime.utcnow()
                db.session.commit()
        return redirect(url_for("admin.anti_cheat_account", account_id=account_id))

    column = _event_account_column()
    events = (
        AntiCheatEvents.query.filter(column == account_id)
        .order_by(AntiCheatEvents.created.desc())
        .limit(300)
        .all()
    )
    if _teams_mode():
        members = list(account.members)
    else:
        members = [account]
    member_ids = [m.id for m in members]

    counts = {}
    for event in events:
        counts[event.type] = counts.get(event.type, 0) + 1

    lockouts = [
        e for e in events
        if e.type == "flag_lockout" and not e.reviewed
        and anti_cheat_utils.lockout_remaining_seconds(e) > 0
    ]
    challenges = Challenges.query.order_by(Challenges.name.asc()).all()
    blocks = [
        b for b in anti_cheat_utils.challenge_blocks() if b["account_id"] == account_id
    ]
    return render_template(
        "admin/anti_cheat_account.html",
        account=account,
        teams_mode=_teams_mode(),
        members=members,
        events=events,
        open_count=AntiCheatEvents.query.filter(
            column == account_id, AntiCheatEvents.reviewed.is_(False)
        ).count(),
        total_count=AntiCheatEvents.query.filter(column == account_id).count(),
        counts=sorted(counts.items(), key=lambda kv: -kv[1]),
        bursts=anti_cheat_utils.fast_solve_bursts(user_ids=member_ids),
        lockouts=lockouts,
        lockout_remaining=anti_cheat_utils.lockout_remaining_seconds,
        blocks=blocks,
        challenges=challenges,
        challenge_names={c.id: c.name for c in challenges},
    )


@admin.route("/admin/anti-cheat/fast-solves", methods=["GET"])
@admins_only
def anti_cheat_fast_solves():
    bursts = anti_cheat_utils.fast_solve_bursts()
    user_ids = {b["user_id"] for b in bursts}
    users = {
        u.id: u for u in Users.query.filter(Users.id.in_(list(user_ids))).all()
    } if user_ids else {}
    return render_template(
        "admin/anti_cheat_fast_solves.html",
        bursts=bursts,
        users=users,
        teams_mode=_teams_mode(),
        fast=anti_cheat_utils.fast_solve_settings(),
    )
