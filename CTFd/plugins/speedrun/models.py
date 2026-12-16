from CTFd.models import db


class SpeedrunState(db.Model):
    """Single-row (id=1) speedrun timeline state. All datetimes are naive UTC.

    ``version`` is SQLAlchemy's version counter: every UPDATE is issued as
    ``... WHERE id=1 AND version=<read version>`` and bumps it by one, so two
    workers racing on the same transition can never both commit it.
    """

    __tablename__ = "speedrun_state"

    id = db.Column(db.Integer, primary_key=True)
    status = db.Column(db.String(16), nullable=False, default="idle")
    start_at = db.Column(db.DateTime)
    phase = db.Column(db.String(16))
    wave_index = db.Column(db.Integer, nullable=False, default=0)
    current_category = db.Column(db.String(80))
    upcoming_category = db.Column(db.String(80))
    phase_started_at = db.Column(db.DateTime)
    phase_ends_at = db.Column(db.DateTime)
    paused_at = db.Column(db.DateTime)
    played = db.Column(db.JSON)
    forced_next = db.Column(db.String(80))
    spin_started_at = db.Column(db.DateTime)
    spin_category = db.Column(db.String(80))
    spin_candidates = db.Column(db.JSON)
    # [[paused_at_iso, resumed_at_iso], ...] for the current phase, so hint
    # marks keep their true wall-clock times across pauses.
    pauses = db.Column(db.JSON)
    version = db.Column(db.Integer, nullable=False, default=0)

    __mapper_args__ = {"version_id_col": version}


class SpeedrunSolveBonus(db.Model):
    """One row per (challenge, rank) claimed by the 1st/2nd/3rd eligible solver.

    The unique constraints make the bonus idempotent: a rank is claimed once
    per challenge and an account claims at most one rank per challenge, even
    with concurrent solves or a listener that runs twice. ``award_id`` is the
    Award created for it (None when the configured bonus for the rank was 0).
    """

    __tablename__ = "speedrun_solve_bonus"
    __table_args__ = (
        db.UniqueConstraint("challenge_id", "rank"),
        db.UniqueConstraint("challenge_id", "account_id"),
    )

    id = db.Column(db.Integer, primary_key=True)
    challenge_id = db.Column(
        db.Integer, db.ForeignKey("challenges.id", ondelete="CASCADE"), nullable=False
    )
    rank = db.Column(db.Integer, nullable=False)
    account_id = db.Column(db.Integer, nullable=False)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="CASCADE"))
    team_id = db.Column(db.Integer, db.ForeignKey("teams.id", ondelete="CASCADE"))
    award_id = db.Column(db.Integer, db.ForeignKey("awards.id", ondelete="SET NULL"))
    value = db.Column(db.Integer, nullable=False, default=0)
    date = db.Column(db.DateTime)
