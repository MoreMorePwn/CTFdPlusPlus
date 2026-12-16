import json
import os
import re
from io import BytesIO

import pytest

from CTFd.models import Files
from CTFd.utils import get_config, set_config
from CTFd.utils.solve_music import (
    get_solve_music,
    get_solve_music_volume,
    parse_solve_music,
    parse_solve_music_volume,
    sniff_audio,
    solve_music_settings,
    solve_music_urls,
)
from tests.helpers import create_ctfd, destroy_ctfd, login_as_user, register_user

# Smallest headers the server-side sniffing recognises.
MP3 = b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"\x00" * 64
WAV = b"RIFF\x24\x00\x00\x00WAVEfmt " + b"\x00" * 64
OGG = b"OggS\x00\x02" + b"\x00" * 64


def upload(client, content, filename):
    with client.session_transaction() as sess:
        nonce = sess.get("nonce")
    r = client.post(
        "/api/v1/files",
        content_type="multipart/form-data",
        data={"file": (BytesIO(content), filename), "nonce": nonce, "type": "standard"},
    )
    assert r.status_code == 200, r.get_data(as_text=True)
    return r.get_json()["data"][0]


def entry(f, name):
    return {"id": f["id"], "location": f["location"], "name": name}


def save(client, entries):
    return client.patch(
        "/api/v1/configs/solve_music", json={"value": json.dumps(entries)}
    )


def solve_music_script(html):
    match = re.search(r"window\.ctfdSolveMusic = (.*?);\n", html)
    assert match, "window.ctfdSolveMusic is not rendered"
    return json.loads(match.group(1))


@pytest.fixture
def app():
    app = create_ctfd()
    yield app
    destroy_ctfd(app)


def test_parse_good_and_bad_json():
    good = [{"id": 1, "location": "abc/song.mp3", "name": "My Song.mp3"}]
    assert parse_solve_music(json.dumps(good)) == good
    assert parse_solve_music(good) == good
    for bad in (None, "", "not json", "{", "{}", '"str"', "42", 42, True, "null"):
        assert parse_solve_music(bad) == []
    mixed = [
        "junk",
        {"id": "x", "location": "a/b.mp3"},
        {"id": 2, "location": "a/b.exe"},
        {"id": 3, "location": "../etc/x.mp3"},
        {"id": 4, "location": "a/ok.OGG"},
        {"id": 4, "location": "a/dup.ogg"},
        {"id": 5, "location": "a/noname.wav", "name": ""},
    ]
    assert parse_solve_music(json.dumps(mixed)) == [
        {"id": 4, "location": "a/ok.OGG", "name": "ok.OGG"},
        {"id": 5, "location": "a/noname.wav", "name": "noname.wav"},
    ]


def test_parse_volume():
    assert parse_solve_music_volume(None) == 100
    assert parse_solve_music_volume("") == 100
    assert parse_solve_music_volume("abc") == 100
    assert parse_solve_music_volume(True) == 100
    assert parse_solve_music_volume("nan") == 100
    assert parse_solve_music_volume(0) == 0
    assert parse_solve_music_volume("40") == 40
    assert parse_solve_music_volume(250) == 100
    assert parse_solve_music_volume(-5) == 0


def test_sniff_audio():
    assert sniff_audio(MP3) == "mp3"
    assert sniff_audio(b"\xff\xfb\x90\x00") == "mp3"
    assert sniff_audio(WAV) == "wav"
    assert sniff_audio(OGG) == "ogg"
    assert sniff_audio(b"\x00\x00\x00\x20ftypM4A ") == "m4a"
    assert sniff_audio(b"\x1a\x45\xdf\xa3\x01") == "webm"
    assert sniff_audio(b"<html>") is None
    assert sniff_audio(b"") is None


def test_helpers_read_config_robustly(app):
    with app.app_context(), app.test_request_context():
        assert get_solve_music() == []
        assert solve_music_urls() == []
        assert get_solve_music_volume() == 100
        assert solve_music_settings() == {"tracks": [], "volume": 1.0}

        set_config("solve_music", "{broken")
        set_config("solve_music_volume", "loud")
        assert get_solve_music() == []
        assert get_solve_music_volume() == 100

        set_config(
            "solve_music",
            json.dumps([{"id": 1, "location": "d41d8/win song.mp3", "name": "Win"}]),
        )
        set_config("solve_music_volume", "35")
        assert solve_music_urls() == ["/files/d41d8/win%20song.mp3"]
        assert solve_music_settings() == {
            "tracks": ["/files/d41d8/win%20song.mp3"],
            "volume": 0.35,
        }


@pytest.mark.parametrize(
    "theme,page", [("ncwsite", "/challenges"), ("ncw2026", "/challenges")]
)
def test_theme_pages_expose_solve_music(theme, page):
    app = create_ctfd(ctf_theme=theme)
    try:
        with app.app_context():
            register_user(app)
            client = login_as_user(app)
            html = client.get(page).get_data(as_text=True)
            assert solve_music_script(html) == {"tracks": [], "volume": 1.0}
            # The global is defined before the theme script that reads it.
            assert html.index("window.ctfdSolveMusic") < html.index(f"js/{theme}.js")

            set_config(
                "solve_music",
                json.dumps([{"id": 7, "location": "abc/victory.ogg", "name": "V"}]),
            )
            set_config("solve_music_volume", "60")
            html = client.get(page).get_data(as_text=True)
            assert solve_music_script(html) == {
                "tracks": ["/files/abc/victory.ogg"],
                "volume": 0.6,
            }
    finally:
        destroy_ctfd(app)


def test_admin_upload_save_and_remove_deletes_file(app):
    with app.app_context():
        client = login_as_user(app, name="admin")
        a = upload(client, MP3, "First Track.mp3")
        b = upload(client, WAV, "second.wav")
        r = save(client, [entry(a, "First Track.mp3"), entry(b, "second.wav")])
        assert r.status_code == 200, r.get_json()
        assert [e["id"] for e in get_solve_music()] == [a["id"], b["id"]]

        path_a = os.path.join(app.config["UPLOAD_FOLDER"], a["location"])
        path_b = os.path.join(app.config["UPLOAD_FOLDER"], b["location"])
        assert os.path.exists(path_a) and os.path.exists(path_b)

        # The uploaded file is publicly served for themes.
        assert client.get("/files/" + a["location"]).status_code == 200

        # Removing an entry deletes its uploaded file and row.
        r = save(client, [entry(b, "second.wav")])
        assert r.status_code == 200
        assert [e["id"] for e in get_solve_music()] == [b["id"]]
        assert not os.path.exists(path_a)
        assert Files.query.filter_by(id=a["id"]).first() is None
        assert os.path.exists(path_b)

        # Deleting the config drops the remaining file too.
        r = client.delete("/api/v1/configs/solve_music", json="")
        assert r.status_code == 200
        assert not os.path.exists(path_b)
        assert Files.query.filter_by(id=b["id"]).first() is None


def test_admin_cannot_save_non_audio(app):
    with app.app_context():
        client = login_as_user(app, name="admin")
        html_file = upload(client, b"<html>not audio</html>", "fake.mp3")
        r = save(client, [entry(html_file, "fake.mp3")])
        assert r.status_code == 400
        assert "not a recognised audio file" in json.dumps(r.get_json())

        text = upload(client, MP3, "notes.txt")
        r = save(client, [{"id": text["id"], "location": text["location"]}])
        assert r.status_code == 400

        r = save(client, [{"id": 999, "location": "nope/missing.mp3"}])
        assert r.status_code == 400
        assert "does not exist" in json.dumps(r.get_json())

        r = client.patch("/api/v1/configs/solve_music", json={"value": "{oops"})
        assert r.status_code == 400

        # Bulk PATCH goes through the same validation.
        r = client.patch(
            "/api/v1/configs",
            json={"solve_music": json.dumps([entry(html_file, "x.mp3")])},
        )
        assert r.status_code == 400
        assert get_solve_music() == []


def test_admin_cannot_save_oversized_file(app):
    from CTFd.utils import solve_music

    with app.app_context():
        client = login_as_user(app, name="admin")
        f = upload(client, MP3 + b"\x00" * 2048, "big.mp3")
        original = solve_music.MAX_FILE_SIZE
        solve_music.MAX_FILE_SIZE = 1024
        try:
            r = save(client, [entry(f, "big.mp3")])
        finally:
            solve_music.MAX_FILE_SIZE = original
        assert r.status_code == 400
        assert "larger than" in json.dumps(r.get_json())


def test_volume_config_validation(app):
    with app.app_context():
        client = login_as_user(app, name="admin")
        for good, stored in (("0", 0), ("55", 55), (100, 100), ("", 100)):
            r = client.patch("/api/v1/configs/solve_music_volume", json={"value": good})
            assert r.status_code == 200, good
            assert get_solve_music_volume() == stored
        for bad in ("101", "-1", "abc", "12.5", True):
            r = client.patch("/api/v1/configs/solve_music_volume", json={"value": bad})
            assert r.status_code == 400, bad
        r = client.patch("/api/v1/configs", json={"solve_music_volume": "300"})
        assert r.status_code == 400
        r = client.post(
            "/api/v1/configs", json={"key": "solve_music_volume", "value": "200"}
        )
        assert r.status_code == 400
        assert get_solve_music_volume() == 100

        # A bad stored value (e.g. written directly to the DB) falls back to 100.
        set_config("solve_music_volume", "999")
        assert get_solve_music_volume() == 100


def test_non_admin_cannot_modify(app):
    with app.app_context():
        register_user(app)
        client = login_as_user(app)
        r = save(client, [])
        assert r.status_code == 403
        r = client.patch("/api/v1/configs/solve_music_volume", json={"value": "10"})
        assert r.status_code == 403
        r = client.patch("/api/v1/configs", json={"solve_music": "[]"})
        assert r.status_code == 403
        r = client.delete("/api/v1/configs/solve_music", json="")
        assert r.status_code == 403
        assert get_config("solve_music") is None

        anonymous = app.test_client()
        r = anonymous.patch("/api/v1/configs/solve_music", json={"value": "[]"})
        assert r.status_code in (302, 403)


def test_admin_config_page_has_section(app):
    with app.app_context():
        client = login_as_user(app, name="admin")
        html = client.get("/admin/config").get_data(as_text=True)
        assert 'id="solve-music"' in html
        assert "Players hear it only with sound turned on." in html
        assert 'id="solve-music-volume"' in html
        assert "up to 15 MB per file" in html


def test_track_count_is_capped(app):
    from CTFd.utils.solve_music import MAX_TRACKS

    assert MAX_TRACKS == 10
    with app.app_context():
        client = login_as_user(app, name="admin")
        entries = [
            {"id": i, "location": "x/{}.mp3".format(i), "name": "{}.mp3".format(i)}
            for i in range(1, MAX_TRACKS + 2)
        ]
        r = save(client, entries)
        assert r.status_code == 400
        assert "At most 10 tracks" in json.dumps(r.get_json())


def test_bulk_patch_validates_every_key_before_saving_music(app):
    """A bad key in the same PATCH must not save the new list (and delete files)."""
    with app.app_context():
        client = login_as_user(app, name="admin")
        a = upload(client, MP3, "keep.mp3")
        assert save(client, [entry(a, "keep.mp3")]).status_code == 200
        path_a = os.path.join(app.config["UPLOAD_FOLDER"], a["location"])

        r = client.patch(
            "/api/v1/configs",
            json={"solve_music": "[]", "solve_music_volume": "loud", "ctf_name": "x"},
        )
        assert r.status_code == 400
        assert [e["id"] for e in get_solve_music()] == [a["id"]]
        assert os.path.exists(path_a)
        assert get_config("ctf_name") != "x"

        r = client.patch(
            "/api/v1/configs", json={"solve_music": "[]", "solve_music_volume": "40"}
        )
        assert r.status_code == 200
        assert get_solve_music() == [] and not os.path.exists(path_a)
        assert get_solve_music_volume() == 40


@pytest.mark.parametrize(
    "path", ["ncwsite/static/js/ncwsite.js", "ncw2026/static/js/ncw2026.js"]
)
def test_themes_load_one_solve_music_track_at_a_time(path):
    """Themes must not download/decode every uploaded track on page load."""
    themes = os.path.join(os.path.dirname(__file__), "..", "..", "CTFd", "themes")
    source = open(os.path.join(themes, path)).read()
    assert "custom.tracks.forEach" not in source
    assert "loadCustomVictory" in source
