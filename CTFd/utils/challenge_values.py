"""
Public (freeze-aware) challenge values.

Dynamic challenges store their *live* value in ``Challenges.value``; every solve
recalculates it (see ``CTFd.plugins.challenges.calculate_value``). That column is
what admins see and it must keep moving during a scoreboard freeze.

Non-admin viewers, however, must not be able to observe post-freeze activity.
Once the freeze time has passed, the public value of a dynamic challenge is the
value its decay function gives for the solves made *before* the freeze. It is
computed on demand from the solve table rather than stored, so nothing has to
be snapshotted or restored: clearing the freeze config makes the live values
public again immediately.
"""

import time

from sqlalchemy import case

from CTFd.cache import cache
from CTFd.models import Challenges
from CTFd.utils import get_config


def get_active_freeze():
    """Return the freeze timestamp if the scoreboard is currently frozen, else None."""
    freeze = get_config("freeze")
    if not freeze:
        return None
    try:
        freeze = int(freeze)
    except (TypeError, ValueError):
        return None
    if freeze > time.time():
        # Before the freeze time every solve counts, so live == public.
        return None
    return freeze


@cache.memoize(timeout=60)
def _frozen_challenge_values(freeze):
    from CTFd.plugins.challenges.decay import DECAY_FUNCTIONS
    from CTFd.utils.challenges import get_solve_counts_for_challenges

    # Solve counts before the freeze, excluding hidden and banned accounts. This
    # is the same population `decay.get_solve_count` uses for live values.
    counts = get_solve_counts_for_challenges(admin=False)

    overrides = {}
    for challenge in Challenges.query.all():
        decay_function = DECAY_FUNCTIONS.get(challenge.function)
        if decay_function is None:
            continue
        try:
            value = decay_function(challenge, solve_count=counts.get(challenge.id, 0))
        except (TypeError, ValueError, ZeroDivisionError):
            # Incomplete decay settings; fall back to the stored value
            continue
        if value != challenge.value:
            overrides[challenge.id] = int(value)
    return overrides


def get_frozen_challenge_values():
    """
    Mapping of challenge_id -> public value for challenges whose public value
    differs from the live ``Challenges.value``. Empty when no freeze is active.
    """
    freeze = get_active_freeze()
    if freeze is None:
        return {}
    return _frozen_challenge_values(freeze)


def get_public_challenge_value(challenge, admin=False):
    if admin or challenge is None:
        return challenge.value if challenge is not None else None
    return get_frozen_challenge_values().get(challenge.id, challenge.value)


def challenge_value_column(admin=False):
    """
    SQL expression for a challenge's value as the viewer should see it. Use it in
    place of ``Challenges.value`` in score aggregations.
    """
    if admin:
        return Challenges.value
    overrides = get_frozen_challenge_values()
    if not overrides:
        return Challenges.value
    return case(overrides, value=Challenges.id, else_=Challenges.value)


def apply_public_values(items, admin=False):
    """
    Rewrite ``challenge.value`` in serialized submissions (dicts with a nested
    ``challenge`` dict) to the public value.
    """
    if admin:
        return items
    overrides = get_frozen_challenge_values()
    if not overrides:
        return items
    for item in items:
        challenge = item.get("challenge") if isinstance(item, dict) else None
        if isinstance(challenge, dict) and challenge.get("id") in overrides:
            challenge["value"] = overrides[challenge["id"]]
    return items


class PublicChallengeView(object):
    """
    Read-only stand-in for a challenge in templates. Every attribute comes from
    the wrapped challenge except ``value``. Wrapping avoids assigning to the ORM
    object, which would mark it dirty and could write the frozen value back.
    """

    def __init__(self, challenge, value):
        object.__setattr__(self, "_challenge", challenge)
        object.__setattr__(self, "value", value)

    def __getattr__(self, name):
        return getattr(self._challenge, name)

    def __setattr__(self, name, value):
        raise AttributeError("PublicChallengeView is read-only")


def public_challenge_view(challenge, admin=False):
    if admin:
        return challenge
    value = get_public_challenge_value(challenge)
    if value == challenge.value:
        return challenge
    return PublicChallengeView(challenge, value)
