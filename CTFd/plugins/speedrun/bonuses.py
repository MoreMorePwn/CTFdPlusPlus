"""First/second/third solve bonuses (speedrun only).

When a correct solve is committed and the solving account is among the first
three *eligible* solvers of the challenge (non-admin, non-hidden, non-banned;
the team in teams mode, the user in users mode; ordered by solve date then id),
it claims its rank (its position among them) and receives an Award worth the
configured bonus for that rank (none when the bonus is 0).

Claims live in ``speedrun_solve_bonus`` whose unique constraints on
(challenge, rank) and (challenge, account) make the bonus idempotent under
retries and concurrent solves. If two near-simultaneous solves commit out of
order and a solve's exact rank was already claimed, it takes the lowest free
rank instead, so both still get a bonus and no rank is handed out twice.
Deadlocks / lock wait timeouts (MariaDB/InnoDB, Postgres) are retried.
"""

import datetime
import time

from flask import current_app
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError, OperationalError

from CTFd.cache import clear_standings
from CTFd.models import Awards, Solves, Teams, Users, db
from CTFd.plugins.speedrun.models import SpeedrunSolveBonus
from CTFd.plugins.speedrun.settings import (
    SOLVE_BONUS_RANKS,
    get_settings,
    speedrun_enabled,
)
from CTFd.utils.config import is_teams_mode

AWARD_CATEGORY = "Speedrun bonus"
RANK_LABELS = {1: "1st", 2: "2nd", 3: "3rd"}
MAX_ATTEMPTS = 6


def _not_true(column):
    return or_(column.is_(None), column.is_(False))


def eligible_solver_accounts(challenge_id, limit=SOLVE_BONUS_RANKS):
    """Account ids of the first ``limit`` eligible solvers, in solve order."""
    teams = is_teams_mode()
    query = (
        Solves.query.join(Users, Users.id == Solves.user_id)
        .filter(Solves.challenge_id == challenge_id)
        .filter(Users.type.notin_(("admin", "assistant")))
        .filter(_not_true(Users.hidden), _not_true(Users.banned))
    )
    if teams:
        query = query.join(Teams, Teams.id == Solves.team_id).filter(
            _not_true(Teams.hidden), _not_true(Teams.banned)
        )
    accounts = []
    for solve in query.order_by(Solves.date.asc(), Solves.id.asc()):
        account_id = solve.team_id if teams else solve.user_id
        if account_id not in accounts:
            accounts.append(account_id)
        if len(accounts) >= limit:
            break
    return accounts


def _is_lock_conflict(error):
    """MariaDB/MySQL deadlock (1213) / lock wait timeout (1205), Postgres
    deadlock / serialization failure: safe to retry the whole claim."""
    orig = getattr(error, "orig", None)
    code = getattr(orig, "args", [None])[0] if orig is not None else None
    if code in (1205, 1213):
        return True
    pgcode = getattr(orig, "pgcode", None)
    if pgcode in ("40001", "40P01"):
        return True
    text = str(error).lower()
    return "deadlock" in text or "lock wait timeout" in text


def award_solve_bonus(challenge, user, team=None):
    """Claim this solve's rank (+ an Award when its bonus is > 0).

    The rank is the account's position among the eligible solver accounts of
    the challenge (solve date, then id), counting every eligible solve, also
    those made before speedrun mode or before bonuses were configured. Claim
    rows are recorded in speedrun mode even when the bonus is 0, so the
    bookkeeping stays exact if bonuses are enabled later. Only if that exact
    rank was already claimed by a concurrent commit does the solve fall back to
    the lowest free rank.

    Returns the SpeedrunSolveBonus row created, or None.
    """
    if not speedrun_enabled() or challenge is None or user is None:
        return None

    teams = is_teams_mode()
    if teams and team is None:
        return None
    account_id = team.id if teams else user.id
    challenge_id = challenge.id
    challenge_name = challenge.name
    user_id = user.id
    team_id = team.id if teams else None

    for attempt in range(MAX_ATTEMPTS):
        bonuses = get_settings()["solve_bonuses"]
        ranking = eligible_solver_accounts(challenge_id)
        if account_id not in ranking:
            return None  # not a top-3 eligible solver (or solve not eligible)
        if SpeedrunSolveBonus.query.filter_by(
            challenge_id=challenge_id, account_id=account_id
        ).first():
            return None  # already recorded (retry / duplicate call)
        claimed = {
            rank
            for (rank,) in SpeedrunSolveBonus.query.with_entities(
                SpeedrunSolveBonus.rank
            ).filter_by(challenge_id=challenge_id)
        }
        rank = ranking.index(account_id) + 1
        if rank in claimed:
            free = [r for r in range(1, SOLVE_BONUS_RANKS + 1) if r not in claimed]
            if not free:
                return None
            rank = free[0]
        value = bonuses[rank - 1]
        now = datetime.datetime.utcnow()
        try:
            row = SpeedrunSolveBonus(
                challenge_id=challenge_id,
                rank=rank,
                account_id=account_id,
                user_id=user_id,
                team_id=team_id,
                value=value,
                date=now,
            )
            db.session.add(row)
            db.session.flush()  # the unique constraints claim the rank here
            if value > 0:
                label = RANK_LABELS[rank]
                award = Awards(
                    user_id=user_id,
                    team_id=team_id,
                    name=f"{label} solve: {challenge_name}"[:80],
                    description=(
                        f"Speedrun bonus for the {label} solve of challenge "
                        f"#{challenge_id} ({challenge_name})"
                    ),
                    value=value,
                    category=AWARD_CATEGORY,
                    icon="crown",
                    date=now,
                )
                db.session.add(award)
                db.session.flush()
                row.award_id = award.id
            db.session.commit()
        except IntegrityError:
            # Another solve claimed this rank (or this account) first: re-check
            db.session.rollback()
            continue
        except OperationalError as e:
            db.session.rollback()
            if _is_lock_conflict(e) and attempt + 1 < MAX_ATTEMPTS:
                time.sleep(0.05 * (attempt + 1))
                continue
            current_app.logger.exception("Could not award a speedrun solve bonus")
            return None
        except Exception:
            db.session.rollback()
            current_app.logger.exception("Could not award a speedrun solve bonus")
            return None
        if value > 0:
            clear_standings()
        return row
    current_app.logger.error(
        "Gave up awarding a speedrun solve bonus for challenge %s", challenge_id
    )
    return None


def solve_bonus_listener(challenge, user, team):
    award_solve_bonus(challenge, user, team)
