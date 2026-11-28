import hashlib
import hmac
import re

from CTFd.plugins import register_plugin_assets_directory

# HMAC flags: the flag content is a template with one "{suffix}" placeholder and the
# flag data is the secret. Every account (team in teams mode, user in users mode) gets
# its own suffix: the first 16 hex chars of HMAC-SHA256(secret, str(account_id)).
HMAC_SUFFIX_PLACEHOLDER = "{suffix}"
HMAC_SUFFIX_LENGTH = 16
_HMAC_SUFFIX_RE = re.compile(r"[0-9a-f]{%d}" % HMAC_SUFFIX_LENGTH)


def hmac_flag_suffix(secret, account_id):
    digest = hmac.new(
        str(secret).encode(), str(account_id).encode(), hashlib.sha256
    ).hexdigest()
    return digest[:HMAC_SUFFIX_LENGTH]


def hmac_flag_is_valid(template, secret):
    return bool(secret) and (template or "").count(HMAC_SUFFIX_PLACEHOLDER) == 1


def render_hmac_flag(template, secret, account_id):
    return template.replace(
        HMAC_SUFFIX_PLACEHOLDER, hmac_flag_suffix(secret, account_id)
    )


def hmac_flag_suffix_of(template, provided):
    """Return the suffix of ``provided`` if it has the template's shape, else None."""
    if (template or "").count(HMAC_SUFFIX_PLACEHOLDER) != 1 or not provided:
        return None
    prefix, postfix = template.split(HMAC_SUFFIX_PLACEHOLDER)
    if len(provided) != len(prefix) + HMAC_SUFFIX_LENGTH + len(postfix):
        return None
    if not (provided.startswith(prefix) and provided.endswith(postfix)):
        return None
    suffix = provided[len(prefix) : len(prefix) + HMAC_SUFFIX_LENGTH]
    return suffix if _HMAC_SUFFIX_RE.fullmatch(suffix) else None


class FlagException(Exception):
    def __init__(self, message):
        self.message = message

    def __str__(self):
        return self.message


class BaseFlag(object):
    name = None
    templates = {}

    @staticmethod
    def compare(self, saved, provided):
        return True


class CTFdStaticFlag(BaseFlag):
    name = "static"
    templates = {  # Nunjucks templates used for key editing & viewing
        "create": "/plugins/flags/assets/static/create.html",
        "update": "/plugins/flags/assets/static/edit.html",
    }

    @staticmethod
    def compare(chal_key_obj, provided):
        saved = chal_key_obj.content
        data = chal_key_obj.data

        if len(saved) != len(provided):
            return False
        result = 0

        if data == "case_insensitive":
            for x, y in zip(saved.lower(), provided.lower()):
                result |= ord(x) ^ ord(y)
        else:
            for x, y in zip(saved, provided):
                result |= ord(x) ^ ord(y)
        return result == 0


class CTFdRegexFlag(BaseFlag):
    name = "regex"
    templates = {  # Nunjucks templates used for key editing & viewing
        "create": "/plugins/flags/assets/regex/create.html",
        "update": "/plugins/flags/assets/regex/edit.html",
    }

    @staticmethod
    def compare(chal_key_obj, provided):
        saved = chal_key_obj.content
        data = chal_key_obj.data

        try:
            if data == "case_insensitive":
                res = re.match(saved, provided, re.IGNORECASE)
            else:
                res = re.match(saved, provided)
        # TODO: this needs plugin improvements. See #1425.
        except re.error as e:
            raise FlagException("Regex parse error occured") from e

        return res and res.group() == provided


class CTFdHMACFlag(BaseFlag):
    """Per-account flag: content is a template with one {suffix}, data is the secret."""

    name = "hmac"
    templates = {  # Nunjucks templates used for key editing & viewing
        "create": "/plugins/flags/assets/hmac/create.html",
        "update": "/plugins/flags/assets/hmac/edit.html",
    }

    @staticmethod
    def compare(chal_key_obj, provided):
        template = chal_key_obj.content or ""
        secret = chal_key_obj.data or ""
        if not hmac_flag_is_valid(template, secret):
            raise FlagException(
                "This challenge's flag is misconfigured, please contact an admin"
            )

        from CTFd.utils.user import get_current_user

        user = get_current_user()
        account_id = getattr(user, "account_id", None)
        if account_id is None:
            return False

        expected = render_hmac_flag(template, secret, account_id)
        return hmac.compare_digest(expected.encode(), (provided or "").encode())


FLAG_CLASSES = {
    "static": CTFdStaticFlag,
    "regex": CTFdRegexFlag,
    "hmac": CTFdHMACFlag,
}


def get_flag_class(class_id):
    cls = FLAG_CLASSES.get(class_id)
    if cls is None:
        raise KeyError
    return cls


def load(app):
    register_plugin_assets_directory(app, base_path="/plugins/flags/assets/")
