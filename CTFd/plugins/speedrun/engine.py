"""Speedrun timeline engine.

The state lives in the single ``speedrun_state`` row and is advanced lazily:
every read (state API, challenge/hint gate) calls :func:`advance`, which
performs every transition whose boundary is ``<= now``. A transition starts the
next phase at the previous phase's *scheduled* end, not at ``now``, so the
timeline stays exact however late the first request after a boundary arrives.

Timeline::

    idle -> scheduled --(start_at - lead_in)--> lead_in [spin wave 1]
         --(start_at)--> wave 1 --> rest 1 [spin wave 2] --> wave 2 --> ...
         --> (pool empty at a wave end) ended

Concurrency: a process-wide lock serialises writers inside one process, the
row is read ``FOR UPDATE`` where the database supports it, and the ``version``
column is an optimistic-lock counter (``UPDATE ... WHERE version = n``), so a
transition (and its random category pick) is committed exactly once even with
several workers.
"""

import datetime
import random
import threading
from types import SimpleNamespace

from flask import current_app, has_request_context, request
from sqlalchemy import and_, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError

from CTFd.cache import clear_challenges
from CTFd.models import Challenges, Hints, Solves, Teams, Users, db
from CTFd.plugins.speedrun.models import SpeedrunState
from CTFd.plugins.speedrun.settings import (
    MAX_SECONDS,
    get_settings,
    rest_seconds_after,
    speedrun_enabled,
    wave_seconds_for,
)
from CTFd.utils.config import is_teams_mode

ACTIVE_PHASES = ("lead_in", "wave", "rest")
EPOCH = datetime.datetime(1970, 1, 1)
REQUEST_CACHE_KEY = "ctfd.speedrun.snapshot"
MAX_TRANSITIONS = 10000

_LOCK = threading.RLock()
_rng = random.SystemRandom()


class ActionError(Exception):
    def __init__(self, message):
        super().__init__(message)
        self.message = message


def utcnow():
    return datetime.datetime.utcnow()


def to_ms(dt):
    if dt is None:
        return None
    return int((dt - EPOCH) // datetime.timedelta(milliseconds=1))


def _seconds(n):
    return datetime.timedelta(seconds=n)


def _dt(value):
    if value is None or isinstance(value, datetime.datetime):
        return value
    return datetime.datetime.fromisoformat(value)


def _iso(dt):
    return dt.isoformat() if dt is not None else None


# --------------------------------------------------------------------------
# Row access
# --------------------------------------------------------------------------


def _load_row(lock=False):
    query = SpeedrunState.query.populate_existing()
    if lock:
        query = query.with_for_update()
    row = query.filter_by(id=1).first()
    if row is None:
        db.session.add(
            SpeedrunState(id=1, status="idle", wave_index=0, played=[], pauses=[])
        )
        try:
            db.session.commit()
        except IntegrityError:
            db.session.rollback()
        query = SpeedrunState.query.populate_existing()
        if lock:
            query = query.with_for_update()
        row = query.filter_by(id=1).first()
    return row


def drawable_filter(query, now=None):
    """Challenges a wave can actually open for every player right now: visible,
    released (``scheduled_at`` passed) and not restricted to a module/audience.
    """
    now = now or utcnow()
    return query.filter(
        Challenges.state == "visible",
        or_(Challenges.scheduled_at.is_(None), Challenges.scheduled_at <= now),
        Challenges.module_id.is_(None),
    )


def eligible_categories(settings=None, now=None):
    """{category: drawable challenge count}, minus excluded categories.

    Challenges without a category, not released yet or restricted to a
    module/audience never make a category eligible.
    """
    settings = settings or get_settings()
    excluded = set(settings["excluded_categories"])
    rows = (
        drawable_filter(
            db.session.query(Challenges.category, func.count(Challenges.id)), now
        )
        .group_by(Challenges.category)
        .all()
    )
    return {cat: n for cat, n in rows if cat and cat not in excluded}


def all_categories():
    """Every category with its total and drawable ("visible") challenge counts."""
    totals = (
        db.session.query(Challenges.category, func.count())
        .group_by(Challenges.category)
        .all()
    )
    drawable = dict(
        drawable_filter(db.session.query(Challenges.category, func.count()))
        .group_by(Challenges.category)
        .all()
    )
    return {
        category: {"total": total, "visible": drawable.get(category, 0)}
        for category, total in totals
        if category
    }


def _pool(row, settings):
    played = set(row.played or [])
    return sorted(c for c in eligible_categories(settings) if c not in played)


# --------------------------------------------------------------------------
# Transitions (mutate the row, never commit)
# --------------------------------------------------------------------------


def _clear_spin(row):
    row.spin_started_at = None
    row.spin_category = None
    row.spin_candidates = None


def _spin(row, settings, at, pool=None):
    """Reveal the next category (forced one if still eligible, else random)."""
    pool = _pool(row, settings) if pool is None else pool
    if not pool:
        return False
    forced = row.forced_next if row.forced_next in pool else None
    choice = forced or _rng.choice(pool)
    row.forced_next = None
    row.upcoming_category = choice
    row.spin_started_at = at
    row.spin_category = choice
    row.spin_candidates = list(pool)
    return True


def _draw_pending(row):
    """A rest whose next category is not drawn yet."""
    return row.phase == "rest" and not row.upcoming_category


def _draw_at(row, settings):
    """When a rest draws: ``draw_seconds`` before the next wave opens, or as soon as
    a shorter rest starts. Follows pauses, extends and passes, since it is read off
    the phase's current start and end."""
    return max(
        row.phase_started_at,
        row.phase_ends_at - _seconds(settings["draw_seconds"]),
    )


def _end(row, at):
    row.status = "ended"
    row.phase = "ended"
    row.current_category = None
    row.upcoming_category = None
    row.phase_started_at = at
    row.phase_ends_at = None
    row.paused_at = None
    row.pauses = []
    _clear_spin(row)


def _enter_lead_in(row, settings, at):
    row.status = "running"
    row.phase = "lead_in"
    row.wave_index = 1
    row.current_category = None
    row.played = []
    row.pauses = []
    row.paused_at = None
    row.phase_started_at = at
    row.phase_ends_at = row.start_at
    if not _spin(row, settings, at):
        _end(row, at)


def _open_wave(row, settings, at):
    category = row.upcoming_category
    if not category:
        # Defensive: a lead-in/rest always spun, but never stall the timeline.
        if not _spin(row, settings, at):
            _end(row, at)
            return
        category = row.upcoming_category
    if row.phase == "rest":
        row.wave_index = (row.wave_index or 0) + 1
    row.phase = "wave"
    row.current_category = category
    row.upcoming_category = None
    row.played = list(row.played or []) + [category]
    row.phase_started_at = at
    row.phase_ends_at = at + _seconds(wave_seconds_for(settings, category))
    row.pauses = []
    _clear_spin(row)


def _close_wave(row, settings, at):
    finished = row.current_category
    pool = _pool(row, settings)
    if not pool:
        _end(row, at)
        return
    row.phase = "rest"
    row.current_category = None
    row.phase_started_at = at
    row.phase_ends_at = at + _seconds(rest_seconds_after(settings, finished))
    row.pauses = []
    row.upcoming_category = None
    _clear_spin(row)
    if _draw_at(row, settings) <= at:
        _spin(row, settings, at, pool=pool)


def _next_boundary(row, settings):
    if row.status == "scheduled" and row.start_at is not None:
        return row.start_at - _seconds(settings["lead_in_seconds"])
    if row.status == "running" and row.phase in ACTIVE_PHASES:
        if _draw_pending(row):
            return _draw_at(row, settings)
        return row.phase_ends_at
    return None


def _due(row, settings, now):
    boundary = _next_boundary(row, settings)
    return boundary is not None and boundary <= now


def _step(row, settings):
    boundary = _next_boundary(row, settings)
    if row.status == "scheduled":
        _enter_lead_in(row, settings, boundary)
    elif _draw_pending(row):
        if not _spin(row, settings, boundary):
            _end(row, boundary)
    elif row.phase in ("lead_in", "rest"):
        _open_wave(row, settings, boundary)
    elif row.phase == "wave":
        _close_wave(row, settings, boundary)


def _run_due(row, settings, now):
    changed = False
    for _ in range(MAX_TRANSITIONS):
        if not _due(row, settings, now):
            break
        _step(row, settings)
        changed = True
    return changed


# --------------------------------------------------------------------------
# Public engine API
# --------------------------------------------------------------------------


def _forget_request_snapshot():
    if has_request_context():
        request.environ.pop(REQUEST_CACHE_KEY, None)


def _after_change(now):
    _forget_request_snapshot()
    clear_challenges()
    try:
        snap = snapshot(now=now, run_advance=False)
        current_app.events_manager.publish(data=serialize(snap), type="speedrun")
    except Exception:
        current_app.logger.exception("Could not publish speedrun state")


def _write(mutate, now):
    """Run ``mutate(row, settings)`` under the lock and commit it once."""
    settings = get_settings()
    with _LOCK:
        last_error = None
        for _ in range(5):
            try:
                row = _load_row(lock=True)
                # One UPDATE (and one version bump) per commit.
                with db.session.no_autoflush:
                    changed = _run_due(row, settings, now)
                    if mutate is not None:
                        mutate(row, settings)
                        changed = True
                        _run_due(row, settings, now)
                if changed:
                    db.session.commit()
                    _after_change(now)
                else:
                    db.session.commit()  # release the row lock
                return row
            except StaleDataError as e:
                # Another worker committed first: reload and re-evaluate.
                db.session.rollback()
                last_error = e
            except Exception:
                db.session.rollback()
                raise
        raise last_error


def advance(now=None):
    """Apply every transition due at ``now`` and return the row."""
    now = now or utcnow()
    row = _load_row()
    if not _due(row, get_settings(), now):
        return row
    return _write(None, now)


def snapshot(now=None, run_advance=True):
    """A detached, request-cached copy of the state (advanced to ``now``)."""
    use_cache = run_advance and now is None and has_request_context()
    if use_cache:
        cached = request.environ.get(REQUEST_CACHE_KEY)
        if cached is not None:
            return cached
    now = now or utcnow()
    row = advance(now) if run_advance else _load_row()
    snap = SimpleNamespace(
        now=now,
        status=row.status,
        start_at=row.start_at,
        phase=row.phase,
        wave_index=row.wave_index or 0,
        current_category=row.current_category,
        upcoming_category=row.upcoming_category,
        phase_started_at=row.phase_started_at,
        phase_ends_at=row.phase_ends_at,
        paused_at=row.paused_at,
        played=list(row.played or []),
        forced_next=row.forced_next,
        spin_started_at=row.spin_started_at,
        spin_category=row.spin_category,
        spin_candidates=list(row.spin_candidates or []),
        pauses=[(_dt(p), _dt(r)) for p, r in (row.pauses or [])],
        version=row.version,
        settings=get_settings(),
        _hint_ids={},
        _first_solve={},
    )
    if use_cache:
        request.environ[REQUEST_CACHE_KEY] = snap
    return snap


current_state = snapshot


# --------------------------------------------------------------------------
# Gates and hints
# --------------------------------------------------------------------------


def challenge_open(snap, challenge, action):
    """Only the running wave's category is open. A pause hides everything,
    exactly like a rest, until the admin resumes."""
    if snap.phase != "wave" or snap.status != "running":
        return False
    return challenge.category == snap.current_category


def wave_mark_time(snap, mark_seconds):
    """Wall-clock UTC time at which the wave clock reaches ``mark_seconds``.

    Pauses push later marks back; marks reached before a pause keep their
    original time. Returns None while paused before the mark is reached.
    """
    if snap.phase != "wave" or snap.phase_started_at is None:
        return None
    paused_total = sum((r - p for p, r in snap.pauses), datetime.timedelta())
    t = snap.phase_started_at - paused_total + _seconds(mark_seconds)
    for paused, resumed in sorted(snap.pauses):
        if paused < t:
            t += resumed - paused
    if snap.paused_at is not None and snap.paused_at < t:
        return None
    return t


def _hint_ids(snap, challenge_id):
    if challenge_id not in snap._hint_ids:
        snap._hint_ids[challenge_id] = [
            hid
            for (hid,) in Hints.query.with_entities(Hints.id)
            .filter_by(challenge_id=challenge_id)
            .order_by(Hints.id.asc())
            .all()
        ]
    return snap._hint_ids[challenge_id]


def first_counted_solve(challenge_id):
    """Date of the first solve by a non-admin, non-hidden, non-banned account."""
    query = (
        Solves.query.join(Users, Users.id == Solves.user_id)
        .filter(Solves.challenge_id == challenge_id)
        .filter(Users.type.notin_(("admin", "assistant")))
        .filter(or_(Users.hidden.is_(None), Users.hidden.is_(False)))
        .filter(or_(Users.banned.is_(None), Users.banned.is_(False)))
    )
    if is_teams_mode():
        query = query.outerjoin(Teams, Teams.id == Solves.team_id).filter(
            or_(
                Teams.id.is_(None),
                and_(
                    or_(Teams.hidden.is_(None), Teams.hidden.is_(False)),
                    or_(Teams.banned.is_(None), Teams.banned.is_(False)),
                ),
            )
        )
    solve = query.order_by(Solves.date.asc()).first()
    return solve.date if solve else None


def _first_solve(snap, challenge_id):
    if challenge_id not in snap._first_solve:
        snap._first_solve[challenge_id] = first_counted_solve(challenge_id)
    return snap._first_solve[challenge_id]


def hint_mark_for(snap, hint):
    marks = snap.settings["hint_marks"]
    if not marks:
        return None
    ids = _hint_ids(snap, hint.challenge_id)
    n = ids.index(hint.id) if hint.id in ids else len(ids)
    return marks[min(n, len(marks) - 1)]


def hint_released(snap, hint):
    marks = snap.settings["hint_marks"]
    if not marks:
        return True
    at = wave_mark_time(snap, hint_mark_for(snap, hint))
    if at is None or snap.now < at:
        return False
    first = _first_solve(snap, hint.challenge_id)
    # Never released if the challenge was already solved before the mark;
    # a solve after the mark does not take an already released hint back.
    return first is None or first >= at


def released_hints(snap):
    """``(challenge_id, n)`` for every hint of the open wave's challenges that is
    released right now, by the same rule as the hint gate (``n``: the hint's 1-based
    number within its challenge); None outside a running wave. The same for every
    player, so clients compare it between updates to announce a hint the moment it
    unlocks (and stay quiet at a mark that released nothing, e.g. all solved)."""
    if snap.phase != "wave" or snap.status != "running":
        return None
    rows = (
        db.session.query(Hints.id, Hints.challenge_id)
        .join(Challenges, Challenges.id == Hints.challenge_id)
        .filter(
            Challenges.category == snap.current_category,
            Challenges.state == "visible",
            or_(
                Challenges.scheduled_at.is_(None),
                Challenges.scheduled_at <= snap.now,
            ),
            Challenges.module_id.is_(None),
        )
        .order_by(Hints.challenge_id.asc(), Hints.id.asc())
        .all()
    )
    # every hint of these challenges is in rows, in order: no _hint_ids query needed
    ids = {}
    for hint_id, challenge_id in rows:
        ids.setdefault(challenge_id, []).append(hint_id)
    for challenge_id, hint_ids in ids.items():
        snap._hint_ids.setdefault(challenge_id, hint_ids)
    return [
        (challenge_id, n)
        for challenge_id, hint_ids in ids.items()
        for n, hint_id in enumerate(hint_ids, 1)
        if hint_released(snap, SimpleNamespace(id=hint_id, challenge_id=challenge_id))
    ]


def next_hint_at(snap):
    if snap.phase != "wave" or snap.status != "running":
        return None
    marks = snap.settings["hint_marks"]
    if not marks:
        return None
    max_hints = (
        db.session.query(func.count(Hints.id))
        .join(Challenges, Challenges.id == Hints.challenge_id)
        .filter(Challenges.category == snap.current_category)
        .filter(
            Challenges.state == "visible",
            or_(
                Challenges.scheduled_at.is_(None),
                Challenges.scheduled_at <= snap.now,
            ),
            Challenges.module_id.is_(None),
        )
        .group_by(Hints.challenge_id)
        .order_by(func.count(Hints.id).desc())
        .first()
    )
    max_hints = max_hints[0] if max_hints else 0
    used = sorted({marks[min(n, len(marks) - 1)] for n in range(max_hints)})
    for mark in used:
        at = wave_mark_time(snap, mark)
        if at is not None and at > snap.now and at < snap.phase_ends_at:
            return at
    return None


# --------------------------------------------------------------------------
# Serialisation
# --------------------------------------------------------------------------


def serialize(snap, admin=False):
    settings = snap.settings
    eligible = eligible_categories(settings)
    played = snap.played
    remaining = sorted(c for c in eligible if c not in set(played))
    total = len(played) if snap.status == "ended" else len(played) + len(remaining)

    lead_in_at = None
    if snap.phase == "lead_in":
        lead_in_at = snap.phase_started_at
    elif snap.start_at is not None:
        lead_in_at = snap.start_at - _seconds(settings["lead_in_seconds"])

    spin = None
    if snap.phase in ("lead_in", "rest") and snap.spin_category:
        spin = {
            "started_at": to_ms(snap.spin_started_at),
            "duration_ms": settings["spin_duration_ms"],
            "category": snap.spin_category,
            "candidates": list(snap.spin_candidates),
        }

    released = released_hints(snap)
    data = {
        "enabled": speedrun_enabled(),
        "server_now": to_ms(utcnow()),
        "status": snap.status,
        "phase": snap.phase,
        "start_at": to_ms(snap.start_at),
        "lead_in_at": to_ms(lead_in_at),
        "phase_started_at": to_ms(snap.phase_started_at),
        "phase_ends_at": to_ms(snap.phase_ends_at),
        "paused_at": to_ms(snap.paused_at),
        "wave": {
            "index": snap.wave_index,
            "total": total,
            "category": snap.current_category if snap.phase == "wave" else None,
        },
        "upcoming_category": snap.upcoming_category,
        "played": list(played),
        "spin": spin,
        "next_hint_at": to_ms(next_hint_at(snap)),
        # a rest whose category is not drawn yet: when the draw starts
        "draw_at": (
            to_ms(_draw_at(snap, settings))
            if _draw_pending(snap) and snap.status in ("running", "paused")
            else None
        ),
        # how many of the wave's hints are out, and the highest hint number among them
        "hints_released": None if released is None else len(released),
        "latest_hint": max((n for _, n in released or ()), default=None),
        "solve_bonuses": list(settings["solve_bonuses"]),
        "version": snap.version,
    }
    if admin:
        data["remaining"] = remaining
        data["forced_next"] = snap.forced_next
        data["settings"] = settings
    return data


# --------------------------------------------------------------------------
# Admin actions
# --------------------------------------------------------------------------


START_AT_ERROR = "start_at must be ISO 8601 or unix milliseconds"


def _parse_start_at(value):
    if isinstance(value, (int, float)):
        return EPOCH + datetime.timedelta(milliseconds=value)
    if isinstance(value, str):
        text = value.strip()
        if text.isdigit():
            return EPOCH + datetime.timedelta(milliseconds=int(text))
        if text.endswith(("Z", "z")):
            text = text[:-1] + "+00:00"
        parsed = datetime.datetime.fromisoformat(text)
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone(datetime.timezone.utc).replace(tzinfo=None)
        return parsed
    raise ValueError(value)


def parse_start_at(value):
    if value is None or value == "" or isinstance(value, bool):
        raise ActionError("start_at is required")
    try:
        # Huge numbers overflow, NaN/Infinity and junk strings are ValueErrors
        return _parse_start_at(value)
    except (ValueError, OverflowError, TypeError):
        raise ActionError(START_AT_ERROR)


def _require_pool(row, settings):
    if not _pool(row, settings):
        raise ActionError(
            "No eligible categories: add visible, released challenges that are not"
            " restricted to a module, or un-exclude categories"
        )


def _action_schedule(payload, now):
    start_at = parse_start_at(payload.get("start_at"))
    if start_at <= now:
        raise ActionError("start_at must be in the future")
    if start_at > now + datetime.timedelta(days=366):
        raise ActionError("start_at must be within a year")

    def mutate(row, settings):
        if row.status not in ("idle", "scheduled"):
            raise ActionError("A run is in progress or over: reset it first")
        _require_pool(row, settings)
        row.status = "scheduled"
        row.start_at = start_at
        row.phase = None
        row.wave_index = 0
        row.played = []
        row.pauses = []
        row.paused_at = None
        row.current_category = None
        row.upcoming_category = None
        row.phase_started_at = None
        row.phase_ends_at = None
        _clear_spin(row)
        # Lead-in already due: it starts now (shortened), not in the past.
        if start_at - _seconds(settings["lead_in_seconds"]) <= now:
            _enter_lead_in(row, settings, now)

    return mutate


def _action_start(payload, now):
    def mutate(row, settings):
        if row.status not in ("idle", "scheduled"):
            raise ActionError("A run is in progress or over: reset it first")
        _require_pool(row, settings)
        row.start_at = now + _seconds(settings["lead_in_seconds"])
        _enter_lead_in(row, settings, now)

    return mutate


def _resume_bookkeeping(row, now):
    delta = now - row.paused_at
    row.pauses = list(row.pauses or []) + [[_iso(row.paused_at), _iso(now)]]
    row.phase_started_at = row.phase_started_at + delta
    row.phase_ends_at = row.phase_ends_at + delta
    if row.phase == "lead_in" and row.start_at is not None:
        row.start_at = row.start_at + delta
    row.paused_at = None
    row.status = "running"


def _action_pass(payload, now):
    def mutate(row, settings):
        if row.status == "scheduled":
            row.start_at = now + _seconds(settings["lead_in_seconds"])
            _enter_lead_in(row, settings, now)
            return
        if row.status not in ("running", "paused") or row.phase not in ACTIVE_PHASES:
            raise ActionError("Nothing to pass: the run is not active")
        if row.status == "paused":
            _resume_bookkeeping(row, now)
        if _draw_pending(row):
            # A rest before its draw skips to the draw: it starts now and the wave
            # opens draw_seconds later (or sooner if the rest ends sooner).
            row.phase_ends_at = min(
                row.phase_ends_at, now + _seconds(settings["draw_seconds"])
            )
            if not _spin(row, settings, now):
                _end(row, now)
            return
        row.phase_ends_at = now
        if row.phase == "lead_in":
            row.start_at = now
        _step(row, settings)

    return mutate


def _action_pause(payload, now):
    def mutate(row, settings):
        if row.status != "running" or row.phase not in ACTIVE_PHASES:
            raise ActionError("Only a running lead-in, wave or rest can be paused")
        row.paused_at = now
        row.status = "paused"

    return mutate


def _action_resume(payload, now):
    def mutate(row, settings):
        if row.status != "paused":
            raise ActionError("The run is not paused")
        _resume_bookkeeping(row, now)

    return mutate


def _action_extend(payload, now):
    seconds = payload.get("seconds")
    if isinstance(seconds, bool):
        seconds = None
    try:
        seconds = int(seconds)
    except (TypeError, ValueError):
        raise ActionError("seconds must be an integer")
    if seconds < 1 or seconds > MAX_SECONDS:
        raise ActionError(f"seconds must be between 1 and {MAX_SECONDS}")
    delta = _seconds(seconds)

    def mutate(row, settings):
        if row.status == "scheduled":
            row.start_at = row.start_at + delta
            return
        if row.status not in ("running", "paused") or row.phase not in ACTIVE_PHASES:
            raise ActionError("Nothing to extend: the run is not active")
        row.phase_ends_at = row.phase_ends_at + delta
        if row.phase == "lead_in":
            row.start_at = row.phase_ends_at

    return mutate


def _action_force(payload, now):
    category = payload.get("category")
    if not isinstance(category, str) or not category:
        raise ActionError("category is required")

    def mutate(row, settings):
        if row.status == "ended":
            raise ActionError("The run is over: reset it first")
        pool = _pool(row, settings)
        if category not in pool:
            raise ActionError(
                f"{category} is not available (already played, excluded or no visible challenges)"
            )
        if (
            row.status in ("running", "paused")
            and row.phase in ("lead_in", "rest")
            and row.upcoming_category
        ):
            # The upcoming category was already revealed: re-spin onto it now.
            row.forced_next = category
            _spin(row, settings, now, pool=pool)
        else:
            row.forced_next = category

    return mutate


def _action_reset(payload, now):
    def mutate(row, settings):
        row.status = "idle"
        row.start_at = None
        row.phase = None
        row.wave_index = 0
        row.current_category = None
        row.upcoming_category = None
        row.phase_started_at = None
        row.phase_ends_at = None
        row.paused_at = None
        row.played = []
        row.pauses = []
        row.forced_next = None
        _clear_spin(row)

    return mutate


ACTIONS = {
    "schedule": _action_schedule,
    "start": _action_start,
    "pass": _action_pass,
    "pause": _action_pause,
    "resume": _action_resume,
    "extend": _action_extend,
    "force": _action_force,
    "reset": _action_reset,
}


def run_action(action, payload=None, now=None):
    if action not in ACTIONS:
        raise ActionError(f"Unknown action: {action}")
    now = now or utcnow()
    mutate = ACTIONS[action](payload or {}, now)
    _write(mutate, now)
    return snapshot(now=now, run_advance=False)


def notify(now=None):
    """Publish the current state (e.g. after a settings or game mode change)."""
    _after_change(now or utcnow())
