from CTFd.models import AntiCheatEvents, db
from tests.helpers import (
    create_ctfd,
    destroy_ctfd,
    gen_team,
    login_as_user,
    register_user,
)


def _event(severity="low", reviewed=False, **kwargs):
    event = AntiCheatEvents(
        type=kwargs.pop("type", "solve_without_open"),
        severity=severity,
        details="test",
        reviewed=reviewed,
        **kwargs,
    )
    db.session.add(event)
    return event


def account_ranking():
    # Imported lazily: CTFd.admin needs an application to import.
    from CTFd.admin.anti_cheat import account_ranking as ranking

    return ranking()


def _nonce(client):
    with client.session_transaction() as sess:
        return sess.get("nonce")


def test_review_toggle_json_updates_in_place():
    app = create_ctfd()
    try:
        with app.app_context():
            register_user(app)
            high = _event("high", user_id=2)
            _event("medium", user_id=2)
            db.session.commit()
            event_id = high.id

            with login_as_user(app, "admin") as client:
                r = client.post(
                    "/admin/anti-cheat/{}/review".format(event_id),
                    data={"reviewed": "true", "nonce": _nonce(client)},
                    headers={"Accept": "application/json"},
                )
                assert r.status_code == 200
                data = r.get_json()["data"]
                assert data["id"] == event_id
                assert data["reviewed"] is True
                assert data["reviewed_at"]
                assert data["stats"] == {"total": 2, "open": 1, "high": 0, "medium": 1}
                assert data["account"] == {"id": 2, "total": 2, "open": 1}

                event = AntiCheatEvents.query.filter_by(id=event_id).one()
                assert event.reviewed is True
                assert event.reviewer_id == 1

                r = client.post(
                    "/admin/anti-cheat/{}/review".format(event_id),
                    data={"reviewed": "false", "nonce": _nonce(client)},
                    headers={"Accept": "application/json"},
                )
                data = r.get_json()["data"]
                assert data["reviewed"] is False
                assert data["reviewed_at"] is None
                assert data["stats"]["open"] == 2
                assert data["stats"]["high"] == 1

                # The nonce is still required on the in-place path.
                r = client.post(
                    "/admin/anti-cheat/{}/review".format(event_id),
                    data={"reviewed": "true"},
                    headers={"Accept": "application/json"},
                )
                assert r.status_code == 403
    finally:
        destroy_ctfd(app)


def test_review_toggle_fallback_redirects_back_to_referring_page():
    app = create_ctfd()
    try:
        with app.app_context():
            register_user(app)
            event = _event("high", user_id=2)
            db.session.commit()
            url = "/admin/anti-cheat/{}/review".format(event.id)

            with login_as_user(app, "admin") as client:
                # Account detail page: stays on the account page.
                r = client.post(
                    url,
                    data={
                        "reviewed": "true",
                        "nonce": _nonce(client),
                        "next": "/admin/anti-cheat/accounts/2",
                    },
                )
                assert r.status_code == 302
                assert r.location.endswith(
                    "/admin/anti-cheat/accounts/2#ac-event-{}".format(event.id)
                )

                # Filtered events list: keeps the filters and page.
                r = client.post(
                    url,
                    data={
                        "reviewed": "false",
                        "nonce": _nonce(client),
                        "next": "/admin/anti-cheat?type=honeypot_flag&reviewed=open&page=2",
                    },
                )
                assert r.location.endswith(
                    "/admin/anti-cheat?type=honeypot_flag&reviewed=open&page=2"
                    "#ac-event-{}".format(event.id)
                )

                # No next: fall back to the Referer when it is an anti-cheat page.
                r = client.post(
                    url,
                    data={"reviewed": "true", "nonce": _nonce(client)},
                    headers={"Referer": "http://localhost/admin/anti-cheat/accounts/2"},
                )
                assert r.location.endswith(
                    "/admin/anti-cheat/accounts/2#ac-event-{}".format(event.id)
                )

                # External or non anti-cheat targets are never followed.
                for bad in [
                    "https://evil.example/admin/anti-cheat",
                    "//evil.example/admin/anti-cheat",
                    "/\\evil.example/admin/anti-cheat",
                    "javascript:alert(1)",
                    "/admin/users",
                    "/admin/anti-cheat-evil",
                    "/admin/anti-cheat/../../logout",
                ]:
                    r = client.post(
                        url,
                        data={"reviewed": "true", "nonce": _nonce(client), "next": bad},
                        headers={"Referer": "https://evil.example/"},
                    )
                    assert r.status_code == 302, bad
                    assert "evil" not in r.location, bad
                    assert r.location.endswith(
                        "/admin/anti-cheat#ac-event-{}".format(event.id)
                    ), (bad, r.location)
    finally:
        destroy_ctfd(app)


def test_account_ranking_counts_only_open_events_users_mode():
    app = create_ctfd()
    try:
        with app.app_context():
            register_user(app, name="noisy", email="noisy@examplectf.com")  # id 2
            register_user(app, name="quiet", email="quiet@examplectf.com")  # id 3
            noisy_events = [_event("high", user_id=2) for _ in range(3)]
            _event("medium", user_id=3)
            _event("low", user_id=3)
            db.session.commit()
            noisy_ids = [event.id for event in noisy_events]

            ranking = account_ranking()
            assert [a["name"] for a in ranking] == ["noisy", "quiet"]
            assert ranking[0]["score"] == 15
            assert ranking[0]["high"] == 3

            with login_as_user(app, "admin") as client:
                for event_id in noisy_ids:
                    r = client.post(
                        "/admin/anti-cheat/{}/review".format(event_id),
                        data={"reviewed": "true", "nonce": _nonce(client)},
                        headers={"Accept": "application/json"},
                    )
                    assert r.status_code == 200

                html = client.get("/admin/anti-cheat/accounts").get_data(as_text=True)
                assert html.index(">quiet<") < html.index(">noisy<")
                assert "3 reviewed" in html

            ranking = account_ranking()
            assert [a["name"] for a in ranking] == ["quiet", "noisy"]
            noisy = ranking[1]
            assert noisy["open"] == 0
            assert noisy["high"] == noisy["medium"] == noisy["low"] == 0
            assert noisy["score"] == 0
            assert noisy["reviewed"] == 3
            assert noisy["total"] == 3
            assert noisy["types"] == []
            assert noisy["reviewed_types"] == ["solve_without_open"]
    finally:
        destroy_ctfd(app)


def test_account_ranking_counts_only_open_events_teams_mode():
    app = create_ctfd(user_mode="teams")
    try:
        with app.app_context():
            red = gen_team(db, name="Team Red", email="red@examplectf.com", member_count=1)
            blue = gen_team(db, name="Team Blue", email="blue@examplectf.com", member_count=1)
            red_id, blue_id = red.id, blue.id
            red_user, blue_user = red.members[0].id, blue.members[0].id
            _event("high", team_id=red_id, user_id=red_user)
            _event("high", team_id=red_id, user_id=red_user)
            _event("medium", team_id=red_id, user_id=red_user, reviewed=True)
            _event("high", team_id=blue_id, user_id=blue_user)
            _event("low", team_id=blue_id, user_id=blue_user)
            db.session.commit()

            ranking = account_ranking()
            assert [a["id"] for a in ranking] == [red_id, blue_id]
            red_entry = ranking[0]
            assert (red_entry["open"], red_entry["reviewed"], red_entry["total"]) == (2, 1, 3)
            assert red_entry["medium"] == 0
            assert red_entry["score"] == 10

            # Reviewing one of Red's high events drops it below Blue.
            event = AntiCheatEvents.query.filter_by(
                team_id=red_id, severity="high"
            ).first()
            with login_as_user(app, "admin") as client:
                client.post(
                    "/admin/anti-cheat/{}/review".format(event.id),
                    data={"reviewed": "true", "nonce": _nonce(client)},
                    headers={"Accept": "application/json"},
                )
                html = client.get("/admin/anti-cheat/accounts").get_data(as_text=True)
                assert html.index(">Team Blue<") < html.index(">Team Red<")

            ranking = account_ranking()
            assert [a["id"] for a in ranking] == [blue_id, red_id]
            assert ranking[1]["score"] == 5
            assert ranking[1]["open"] == 1
            assert ranking[1]["reviewed"] == 2
    finally:
        destroy_ctfd(app)


def test_review_pages_render_toggle():
    app = create_ctfd()
    try:
        with app.app_context():
            register_user(app)
            _event("high", user_id=2)
            _event("low", user_id=2, reviewed=True)
            db.session.commit()
            with login_as_user(app, "admin") as client:
                for path in ["/admin/anti-cheat", "/admin/anti-cheat/accounts/2"]:
                    html = client.get(path).get_data(as_text=True)
                    assert "fa-regular fa-square-minus" in html, path
                    assert "fa-solid fa-square-check" in html, path
                    assert 'class="ac-review-form"' in html, path
                    assert 'name="next" value="{}"'.format(path) in html, path
                html = client.get("/admin/anti-cheat/accounts/2").get_data(as_text=True)
                assert 'data-ac-account-stat="open" data-ac-account="2">1<' in html
    finally:
        destroy_ctfd(app)
