"""Admin-uploaded "solve music": tracks played on the correct-flag screen.

Admins upload audio through the regular files API (``/api/v1/files``) and the
list is kept in the ``solve_music`` config as JSON::

    [{"id": <file id>, "location": "<files location>", "name": "<original name>"}]

Themes that support it read the public URLs through the ``solve_music_urls()``
Jinja global and play a random one instead of their built-in victory track.
"""

import json
import posixpath

from flask import url_for

from CTFd.models import Files
from CTFd.utils import get_config, set_config

SOLVE_MUSIC_KEY = "solve_music"
SOLVE_MUSIC_VOLUME_KEY = "solve_music_volume"
DEFAULT_VOLUME = 100
ALLOWED_EXTENSIONS = ("mp3", "ogg", "wav", "m4a", "webm", "opus")
MAX_FILE_SIZE = 15 * 1024 * 1024  # 15 MB per track
# Themes pick one track at random per correct solve and only download that one,
# but keep the list short: every track is a separate upload to manage.
MAX_TRACKS = 10
MAX_NAME_LENGTH = 200


def _extension(path):
    return posixpath.splitext(str(path or ""))[1].lower().lstrip(".")


def allowed_extension(path):
    return _extension(path) in ALLOWED_EXTENSIONS


def sniff_audio(head):
    """Return the audio container found in the first bytes of a file, or None."""
    if not head:
        return None
    if head.startswith(b"ID3"):
        return "mp3"
    if len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0:
        return "mp3"  # Bare MPEG audio frame (no ID3 tag)
    if head.startswith(b"OggS"):
        return "ogg"  # Ogg Vorbis and Opus
    if head.startswith(b"RIFF") and head[8:12] == b"WAVE":
        return "wav"
    if head[4:8] == b"ftyp":
        return "m4a"  # MPEG-4 audio
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return "webm"  # Matroska / WebM
    return None


def _clean_entry(raw):
    """Shape check for one stored entry. Returns a clean dict or None."""
    if not isinstance(raw, dict):
        return None
    try:
        file_id = int(raw.get("id"))
    except (TypeError, ValueError):
        return None
    location = raw.get("location")
    if not isinstance(location, str) or not location or not allowed_extension(location):
        return None
    # Locations are "<dir>/<file>" as written by the uploaders; reject anything else.
    if location.startswith("/") or ".." in location.split("/"):
        return None
    name = raw.get("name")
    if not isinstance(name, str) or not name.strip():
        name = posixpath.basename(location)
    return {"id": file_id, "location": location, "name": name.strip()[:MAX_NAME_LENGTH]}


def parse_solve_music(value):
    """Parse a stored/submitted value into a list of entries, dropping anything malformed."""
    if value is None or value == "":
        return []
    if isinstance(value, (bytes, bytearray)):
        value = value.decode("utf-8", "replace")
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (TypeError, ValueError):
            return []
    if not isinstance(value, list):
        return []
    entries = []
    seen = set()
    for raw in value:
        entry = _clean_entry(raw)
        if entry is None or entry["id"] in seen:
            continue
        seen.add(entry["id"])
        entries.append(entry)
    return entries


def get_solve_music():
    """Entries currently configured. Never raises on bad or missing config."""
    try:
        return parse_solve_music(get_config(SOLVE_MUSIC_KEY))
    except Exception:
        return []


def solve_music_urls():
    """Public URLs of the configured tracks (empty list when none)."""
    return [
        url_for("views.files", path=entry["location"]) for entry in get_solve_music()
    ]


def parse_solve_music_volume(value):
    """Stored volume as an int 0-100. Bad or missing values fall back to 100."""
    if isinstance(value, bool) or value is None:
        return DEFAULT_VOLUME
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return DEFAULT_VOLUME
    if number != number:  # NaN
        return DEFAULT_VOLUME
    return int(round(min(100.0, max(0.0, number))))


def get_solve_music_volume():
    try:
        return parse_solve_music_volume(get_config(SOLVE_MUSIC_VOLUME_KEY))
    except Exception:
        return DEFAULT_VOLUME


def validate_solve_music_volume(value):
    """Strict check for writes. Returns ``(volume, error)``."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return DEFAULT_VOLUME, None
    if isinstance(value, bool):
        return None, "Volume must be a whole number from 0 to 100"
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None, "Volume must be a whole number from 0 to 100"
    if number != number or not 0 <= number <= 100 or number != int(number):
        return None, "Volume must be a whole number from 0 to 100"
    return int(number), None


def solve_music_settings():
    """What themes need: ``{"tracks": [urls], "volume": 0.0-1.0}``."""
    return {
        "tracks": solve_music_urls(),
        "volume": get_solve_music_volume() / 100.0,
    }


def _check_file(entry):
    """Validate an uploaded file against the audio rules. Returns an error string or None."""
    from CTFd.utils.uploads import get_uploader

    f = Files.query.filter_by(id=entry["id"]).first()
    if f is None:
        return "File {} does not exist".format(entry["id"])
    if f.type != "standard":
        return "File {} is not a standalone upload".format(entry["id"])
    if f.location != entry["location"]:
        return "File {} location does not match".format(entry["id"])
    if not allowed_extension(f.location):
        return "{}: only {} files are accepted".format(
            entry["name"], ", ".join(ALLOWED_EXTENSIONS)
        )
    try:
        with get_uploader().open(f.location, mode="rb") as fp:
            head = fp.read(16)
            fp.seek(0, 2)
            size = fp.tell()
    except Exception:
        return "{}: the uploaded file could not be read".format(entry["name"])
    if size > MAX_FILE_SIZE:
        return "{}: larger than {} MB".format(
            entry["name"], MAX_FILE_SIZE // (1024 * 1024)
        )
    if sniff_audio(head) is None:
        return "{}: not a recognised audio file".format(entry["name"])
    return None


def _delete_files(file_ids):
    from CTFd.utils.uploads import delete_file

    for file_id in file_ids:
        f = Files.query.filter_by(id=file_id, type="standard").first()
        if f is None:
            continue
        try:
            delete_file(file_id=f.id)
        except Exception:
            pass


def validate_solve_music(value):
    """Validate a new list (JSON string or list) without storing anything.

    New entries must point at an uploaded audio file. Returns
    ``(entries, errors)``.
    """
    if value is None or (isinstance(value, str) and not value.strip()):
        value = []
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return None, ["Value must be a JSON list"]
    if not isinstance(value, list):
        return None, ["Value must be a JSON list"]
    if len(value) > MAX_TRACKS:
        return None, ["At most {} tracks can be configured".format(MAX_TRACKS)]

    entries = []
    errors = []
    for raw in value:
        entry = _clean_entry(raw)
        if entry is None:
            errors.append(
                "Each entry needs an id and a location ending in one of: {}".format(
                    ", ".join(ALLOWED_EXTENSIONS)
                )
            )
        elif any(e["id"] == entry["id"] for e in entries):
            errors.append("File {} is listed twice".format(entry["id"]))
        else:
            entries.append(entry)
    if errors:
        return None, errors

    previous = {e["id"]: e for e in get_solve_music()}
    for entry in entries:
        if previous.get(entry["id"], {}).get("location") == entry["location"]:
            continue  # Already validated when it was added
        error = _check_file(entry)
        if error:
            errors.append(error)
    if errors:
        return None, errors
    return entries, []


def store_solve_music(entries):
    """Store an already validated list; files dropped from the list are deleted."""
    previous = {e["id"] for e in get_solve_music()}
    set_config(SOLVE_MUSIC_KEY, json.dumps(entries))
    kept = {e["id"] for e in entries}
    _delete_files([file_id for file_id in previous if file_id not in kept])


def save_solve_music(value):
    """Validate and store a new list (JSON string or list).

    Entries that were in the previous list but not in the new one have their
    uploaded file deleted. Returns ``(entries, errors)``; nothing is stored or
    deleted when there are errors.
    """
    entries, errors = validate_solve_music(value)
    if errors:
        return None, errors
    store_solve_music(entries)
    return entries, []


def clear_solve_music():
    """Delete every configured track's file (used when the config is deleted)."""
    _delete_files([e["id"] for e in get_solve_music()])
