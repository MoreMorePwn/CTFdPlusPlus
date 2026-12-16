from typing import List

from flask import request
from flask_restx import Namespace, Resource

from CTFd.api.v1.helpers.request import validate_args
from CTFd.api.v1.helpers.schemas import sqlalchemy_to_pydantic
from CTFd.api.v1.schemas import APIDetailedSuccessResponse, APIListSuccessResponse
from CTFd.cache import clear_challenges, clear_config, clear_standings
from CTFd.constants import RawEnum
from CTFd.models import Configs, Fields, db
from CTFd.schemas.config import ConfigSchema
from CTFd.schemas.fields import FieldSchema
from CTFd.utils import set_config
from CTFd.utils.decorators import admins_only
from CTFd.utils.helpers.models import build_model_filters
from CTFd.utils.solve_music import (
    SOLVE_MUSIC_KEY,
    SOLVE_MUSIC_VOLUME_KEY,
    clear_solve_music,
    save_solve_music,
    store_solve_music,
    validate_solve_music,
    validate_solve_music_volume,
)

configs_namespace = Namespace("configs", description="Endpoint to retrieve Configs")

ConfigModel = sqlalchemy_to_pydantic(Configs)


class ConfigDetailedSuccessResponse(APIDetailedSuccessResponse):
    data: ConfigModel


class ConfigListSuccessResponse(APIListSuccessResponse):
    data: List[ConfigModel]


configs_namespace.schema_model(
    "ConfigDetailedSuccessResponse", ConfigDetailedSuccessResponse.apidoc()
)

configs_namespace.schema_model(
    "ConfigListSuccessResponse", ConfigListSuccessResponse.apidoc()
)


# Keys the generic configs API refuses to write, with the reason. game_mode has
# side effects (a running event must be reset, jeopardy start/end/pause are
# cleared, players are notified) that only its dedicated endpoint applies.
PROTECTED_CONFIG_KEYS = {
    "user_mode": "user_mode can only be changed by resetting CTFd from the CLI",
    "game_mode": (
        "game_mode can only be changed from Admin > Event (or the setup wizard)"
    ),
}


def disallow_user_mode_change(key):
    reason = PROTECTED_CONFIG_KEYS.get(str(key))
    if reason:
        return {"success": False, "errors": {"key": [reason]}}, 400
    return None


def save_solve_music_config(value):
    """solve_music is validated (uploaded audio files only) and prunes removed files."""
    _entries, errors = save_solve_music(value)
    if errors:
        return {"success": False, "errors": {"value": errors}}, 400
    return None


def check_solve_music_volume(key, value):
    """solve_music_volume must be a whole number 0-100. Returns (value, error response)."""
    if key != SOLVE_MUSIC_VOLUME_KEY:
        return value, None
    volume, error = validate_solve_music_volume(value)
    if error:
        return None, ({"success": False, "errors": {"value": [error]}}, 400)
    return str(volume), None


@configs_namespace.route("")
class ConfigList(Resource):
    @admins_only
    @configs_namespace.doc(
        description="Endpoint to get Config objects in bulk",
        responses={
            200: ("Success", "ConfigListSuccessResponse"),
            400: (
                "An error occured processing the provided or stored data",
                "APISimpleErrorResponse",
            ),
        },
    )
    @validate_args(
        {
            "key": (str, None),
            "value": (str, None),
            "q": (str, None),
            "field": (RawEnum("ConfigFields", {"key": "key", "value": "value"}), None),
        },
        location="query",
    )
    def get(self, query_args):
        q = query_args.pop("q", None)
        field = str(query_args.pop("field", None))
        filters = build_model_filters(model=Configs, query=q, field=field)

        configs = Configs.query.filter_by(**query_args).filter(*filters).all()
        schema = ConfigSchema(many=True)
        response = schema.dump(configs)
        if response.errors:
            return {"success": False, "errors": response.errors}, 400

        return {"success": True, "data": response.data}

    @admins_only
    @configs_namespace.doc(
        description="Endpoint to get create a Config object",
        responses={
            200: ("Success", "ConfigDetailedSuccessResponse"),
            400: (
                "An error occured processing the provided or stored data",
                "APISimpleErrorResponse",
            ),
        },
    )
    def post(self):
        req = request.get_json()
        disallowed = disallow_user_mode_change(req.get("key"))
        if disallowed:
            return disallowed

        if req.get("key") == SOLVE_MUSIC_KEY:
            failed = save_solve_music_config(req.get("value"))
            if failed:
                return failed
            clear_config()
            config = Configs.query.filter_by(key=SOLVE_MUSIC_KEY).first()
            return {"success": True, "data": ConfigSchema().dump(config).data}

        if req.get("key") == SOLVE_MUSIC_VOLUME_KEY:
            req["value"], failed = check_solve_music_volume(
                req.get("key"), req.get("value")
            )
            if failed:
                return failed

        schema = ConfigSchema()
        response = schema.load(req)

        if response.errors:
            return {"success": False, "errors": response.errors}, 400

        db.session.add(response.data)
        db.session.commit()

        response = schema.dump(response.data)
        db.session.close()

        clear_config()
        clear_standings()
        clear_challenges()

        return {"success": True, "data": response.data}

    @admins_only
    @configs_namespace.doc(
        description="Endpoint to get patch Config objects in bulk",
        responses={200: ("Success", "APISimpleSuccessResponse")},
    )
    def patch(self):
        req = request.get_json()
        if not isinstance(req, dict):
            return {"success": False, "errors": {"": ["Expected a JSON object"]}}, 400
        schema = ConfigSchema()

        # Validate every key first so a bad key never leaves the request
        # half-applied (e.g. solve music saved and old files deleted).
        updates = []
        solve_music_entries = None
        for key, value in req.items():
            disallowed = disallow_user_mode_change(key)
            if disallowed:
                return disallowed

            if key == SOLVE_MUSIC_KEY:
                solve_music_entries, errors = validate_solve_music(value)
                if errors:
                    return {"success": False, "errors": {"value": errors}}, 400
                continue

            value, failed = check_solve_music_volume(key, value)
            if failed:
                return failed

            response = schema.load({"key": key, "value": value})
            if response.errors:
                return {"success": False, "errors": response.errors}, 400
            updates.append((key, value))

        if solve_music_entries is not None:
            store_solve_music(solve_music_entries)
        for key, value in updates:
            set_config(key=key, value=value)

        clear_config()
        clear_standings()
        clear_challenges()

        return {"success": True}


@configs_namespace.route("/<config_key>")
class Config(Resource):
    @admins_only
    @configs_namespace.doc(
        description="Endpoint to get a specific Config object",
        responses={
            200: ("Success", "ConfigDetailedSuccessResponse"),
            400: (
                "An error occured processing the provided or stored data",
                "APISimpleErrorResponse",
            ),
        },
    )
    def get(self, config_key):
        config = Configs.query.filter_by(key=config_key).first_or_404()
        schema = ConfigSchema()
        response = schema.dump(config)
        return {"success": True, "data": response.data}

    @admins_only
    @configs_namespace.doc(
        description="Endpoint to edit a specific Config object",
        responses={
            200: ("Success", "ConfigDetailedSuccessResponse"),
            400: (
                "An error occured processing the provided or stored data",
                "APISimpleErrorResponse",
            ),
        },
    )
    def patch(self, config_key):
        disallowed = disallow_user_mode_change(config_key)
        if disallowed:
            return disallowed

        data = request.get_json()
        if config_key == SOLVE_MUSIC_KEY:
            failed = save_solve_music_config((data or {}).get("value"))
            if failed:
                return failed
            clear_config()
            config = Configs.query.filter_by(key=SOLVE_MUSIC_KEY).first()
            return {"success": True, "data": ConfigSchema().dump(config).data}

        if config_key == SOLVE_MUSIC_VOLUME_KEY:
            data = dict(data or {})
            data["value"], failed = check_solve_music_volume(
                config_key, data.get("value")
            )
            if failed:
                return failed

        config = Configs.query.filter_by(key=config_key).first()
        if config:
            schema = ConfigSchema(instance=config, partial=True)
            response = schema.load(data)
        else:
            schema = ConfigSchema()
            data["key"] = config_key
            response = schema.load(data)

        if response.errors:
            return {"success": False, "errors": response.errors}, 400

        db.session.add(response.data)
        db.session.commit()

        response = schema.dump(response.data)
        db.session.close()

        clear_config()
        clear_standings()
        clear_challenges()

        return {"success": True, "data": response.data}

    @admins_only
    @configs_namespace.doc(
        description="Endpoint to delete a Config object",
        responses={200: ("Success", "APISimpleSuccessResponse")},
    )
    def delete(self, config_key):
        disallowed = disallow_user_mode_change(config_key)
        if disallowed:
            return disallowed

        config = Configs.query.filter_by(key=config_key).first_or_404()
        if config_key == SOLVE_MUSIC_KEY:
            clear_solve_music()

        db.session.delete(config)
        db.session.commit()
        db.session.close()

        clear_config()
        clear_standings()
        clear_challenges()

        return {"success": True}


@configs_namespace.route("/fields")
class FieldList(Resource):
    @admins_only
    @validate_args(
        {
            "type": (str, None),
            "q": (str, None),
            "field": (RawEnum("FieldFields", {"description": "description"}), None),
        },
        location="query",
    )
    def get(self, query_args):
        q = query_args.pop("q", None)
        field = str(query_args.pop("field", None))
        filters = build_model_filters(model=Fields, query=q, field=field)

        fields = Fields.query.filter_by(**query_args).filter(*filters).all()
        schema = FieldSchema(many=True)

        response = schema.dump(fields)

        if response.errors:
            return {"success": False, "errors": response.errors}, 400

        return {"success": True, "data": response.data}

    @admins_only
    def post(self):
        req = request.get_json()
        schema = FieldSchema()
        response = schema.load(req, session=db.session)

        if response.errors:
            return {"success": False, "errors": response.errors}, 400

        db.session.add(response.data)
        db.session.commit()

        response = schema.dump(response.data)
        db.session.close()

        return {"success": True, "data": response.data}


@configs_namespace.route("/fields/<field_id>")
class Field(Resource):
    @admins_only
    def get(self, field_id):
        field = Fields.query.filter_by(id=field_id).first_or_404()
        schema = FieldSchema()

        response = schema.dump(field)

        if response.errors:
            return {"success": False, "errors": response.errors}, 400

        return {"success": True, "data": response.data}

    @admins_only
    def patch(self, field_id):
        field = Fields.query.filter_by(id=field_id).first_or_404()
        schema = FieldSchema()

        req = request.get_json()

        response = schema.load(req, session=db.session, instance=field)
        if response.errors:
            return {"success": False, "errors": response.errors}, 400

        db.session.commit()

        response = schema.dump(response.data)
        db.session.close()

        return {"success": True, "data": response.data}

    @admins_only
    def delete(self, field_id):
        field = Fields.query.filter_by(id=field_id).first_or_404()
        db.session.delete(field)
        db.session.commit()
        db.session.close()

        return {"success": True}
