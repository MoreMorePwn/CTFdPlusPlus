from marshmallow import fields, post_dump

from CTFd.models import Submissions, ma
from CTFd.schemas.challenges import ChallengeSchema
from CTFd.schemas.files import FileSchema
from CTFd.schemas.teams import TeamSchema
from CTFd.schemas.users import UserSchema
from CTFd.utils import string_types


class SubmissionSchema(ma.ModelSchema):
    challenge = fields.Nested(ChallengeSchema, only=["id", "name", "category", "value"])
    user = fields.Nested(UserSchema, only=["id", "name"])
    team = fields.Nested(TeamSchema, only=["id", "name"])
    solver_files = fields.Nested(
        FileSchema, many=True, only=["id", "location", "sha1sum"]
    )

    class Meta:
        model = Submissions
        include_fk = True
        dump_only = ("id",)

    views = {
        "admin": [
            "provided",
            "ai_source",
            "solver_files",
            "verified",
            "ip",
            "user_agent",
            "browser_fingerprint",
            "challenge_id",
            "challenge",
            "user",
            "team",
            "date",
            "type",
            "id",
        ],
        "user": ["challenge_id", "challenge", "user", "team", "date", "type", "id"],
        "self": [
            "challenge_id",
            "challenge",
            "user",
            "team",
            "date",
            "type",
            "id",
            "provided",
            "ai_source",
            "solver_files",
        ],
    }

    def __init__(self, view=None, *args, **kwargs):
        # Non-admin views show challenge values as they were at freeze time
        self._public_values = view in ("user", "self")
        if view:
            if isinstance(view, string_types):
                kwargs["only"] = self.views[view]
            elif isinstance(view, list):
                # TODO: CTFd 4.0 Passing a list of fields to SubmissionSchema as the view will be removed
                print(
                    "Passing a list of fields to SubmissionSchema will be removed in CTFd 4.0. Please pass a view name instead."
                )
                kwargs["only"] = view

        super(SubmissionSchema, self).__init__(*args, **kwargs)

    @post_dump(pass_many=True)
    def apply_public_challenge_values(self, data, many):
        if not self._public_values:
            return data
        from CTFd.utils.challenge_values import apply_public_values

        apply_public_values(data if many else [data])
        return data
