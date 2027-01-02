import pathlib
from io import BytesIO

from werkzeug.security import generate_password_hash

from models import Attachment, User, db


def day_files(client):
    return {"attachments": client.get("/month?year=2026&month=5").json["attachments"].get("11", [])}


def test_index_anonymous(client):
    assert client.get("/").status_code == 200


def test_index_anonymous_shows_sign_in(client):
    html = client.get("/").get_data(as_text=True)
    assert "signed-out" in html and "Sign in" in html


def test_calendar_data_requires_sign_in(client):
    for url in ("/month?year=2026&month=5", "/get_year?year=2026"):
        response = client.get(url)
        assert response.status_code == 401 and response.json["message"] == "Please sign in again."


def test_get_month_signed_in(authed_client):
    body = authed_client.get("/month?year=2026&month=5").json
    assert body["events"] == [] and body["moods"] == {}
    assert len(authed_client.get("/get_year?year=2026").get_json()["months"]) == 12


def test_first_run_card_until_something_is_logged(authed_client):
    assert authed_client.get("/month?year=2026&month=5").json["first_run"] is True
    authed_client.post("/mood/update", json={"year": 2026, "month": 5, "day": 1, "mood": "good"})
    for month in (5, 6):
        assert authed_client.get(f"/month?year=2026&month={month}").json["first_run"] is False


def test_events_requires_auth(client):
    response = client.get("/events?year=2026&month=5&day=11")
    assert response.status_code == 401


def test_login_rejects_bad_password(client, user):
    response = client.post("/auth/login", data={"username": "grey", "password": "wrong"})
    assert response.status_code == 401


def test_event_crud(authed_client):
    create = authed_client.post("/events", json={
        "name": "Coffee",
        "start_date": "2026-05-11",
        "start_time": "14:00",
        "end_date": "2026-05-11",
        "end_time": "15:00",
        "where": "Blue Bottle",
        "with_who": "Sam",
        "notes": "monthly catch-up",
    })
    assert create.status_code == 200

    listed = authed_client.get("/events?year=2026&month=5&day=11").get_json()
    assert len(listed["events"]) == 1
    event = listed["events"][0]
    assert event["name"] == "Coffee"
    assert event["where"] == "Blue Bottle"

    skip = {"id", "subevents", "start_time", "end_time"}
    updated = authed_client.put(f"/events/{event['id']}", json={
        **{k: v for k, v in event.items() if k not in skip},
        "name": "Coffee with Sam",
        "start_date": "2026-05-11",
        "start_time": "14:30",
        "end_date": "2026-05-11",
        "end_time": "15:30",
    })
    assert updated.status_code == 200
    refreshed = authed_client.get("/events?year=2026&month=5&day=11").get_json()
    assert refreshed["events"][0]["name"] == "Coffee with Sam"

    deleted = authed_client.delete(f"/events/{event['id']}")
    assert deleted.status_code == 200
    assert authed_client.get("/events?year=2026&month=5&day=11").get_json()["events"] == []


def test_subevent_crud(authed_client):
    parent = authed_client.post("/events", json={
        "name": "Conference",
        "start_date": "2026-05-11",
        "start_time": "09:00",
        "end_date": "2026-05-11",
        "end_time": "17:00",
    })
    assert parent.status_code == 200
    parent_id = authed_client.get("/events?year=2026&month=5&day=11").get_json()["events"][0]["id"]

    sub = authed_client.post(f"/events/{parent_id}/subevents", json={
        "name": "Opening keynote",
        "start_date": "2026-05-11",
        "start_time": "09:30",
        "end_date": "2026-05-11",
        "end_time": "10:30",
    })
    assert sub.status_code == 200

    listing = authed_client.get("/events?year=2026&month=5&day=11").get_json()
    sub_id = listing["events"][0]["subevents"][0]["id"]

    # A moment dated outside its entry stretches the entry rather than failing.
    later = authed_client.post(f"/events/{parent_id}/subevents", json={
        "name": "After party",
        "start_date": "2026-05-12",
        "start_time": "20:00",
        "end_date": "2026-05-12",
        "end_time": "23:00",
    })
    assert later.status_code == 200 and "now runs" in later.get_json()["stretched"]

    deleted = authed_client.delete(f"/events/subevents/{sub_id}")
    assert deleted.status_code == 200


def test_mood_update_and_marker(authed_client):
    update = authed_client.post("/mood/update", json={
        "year": 2026, "month": 5, "day": 11, "mood": "great",
    })
    assert update.status_code == 200

    assert authed_client.get("/month?year=2026&month=5").json["moods"] == {"11": "great"}

    toggle = authed_client.post("/mood/marker/toggle", json={
        "year": 2026, "month": 5, "day": 11,
    })
    assert toggle.status_code == 200
    assert toggle.get_json()["has_marker"] is True
    assert authed_client.get("/month?year=2026&month=5").json["marked"] == [11]


def _png(size=(40, 30)):
    from PIL import Image
    buf = BytesIO()
    Image.new("RGB", size, (200, 180, 160)).save(buf, "PNG")
    return buf.getvalue()


def _upload(
    client, year, month, day,
    *, filename="receipt.png", mime="image/png", content=None,
):
    if content is None:
        content = _png()
    return client.post(
        "/attachments",
        data={
            "year": year, "month": month, "day": day,
            "file": (BytesIO(content), filename, mime),
        },
        content_type="multipart/form-data",
    )


def test_attachment_upload_and_list(authed_client):
    response = _upload(authed_client, 2026, 5, 11)
    assert response.status_code == 200
    payload = response.get_json()["attachment"]
    assert payload["filename"] == "receipt.png"
    assert payload["mime_type"] == "image/png"
    assert payload["size_bytes"] == len(_png())

    listed = day_files(authed_client)
    assert len(listed["attachments"]) == 1
    assert listed["attachments"][0]["filename"] == "receipt.png"


def test_attachment_download_serves_bytes(authed_client):
    content = _png((12, 9))
    upload = _upload(authed_client, 2026, 5, 11, content=content)
    attachment_id = upload.get_json()["attachment"]["id"]

    response = authed_client.get(f"/attachments/{attachment_id}")
    assert response.status_code == 200
    assert response.data == content
    assert response.headers["Content-Type"].startswith("image/png")


def test_attachment_delete_is_undoable_then_purged(authed_client, app):
    upload = _upload(authed_client, 2026, 5, 11)
    attachment_id = upload.get_json()["attachment"]["id"]

    with app.app_context():
        stored_name = db.session.get(Attachment, attachment_id).stored_name
    file_path = pathlib.Path(app.config["ATTACHMENT_DIR"]) / stored_name
    assert file_path.exists()

    deleted = authed_client.delete(f"/attachments/{attachment_id}")
    assert deleted.status_code == 200
    after = day_files(authed_client)
    assert after["attachments"] == []
    assert file_path.exists()                      # kept so Undo can restore it

    assert authed_client.post(f"/attachments/{attachment_id}/restore").status_code == 200
    back = day_files(authed_client)
    assert [a["id"] for a in back["attachments"]] == [attachment_id]

    authed_client.delete(f"/attachments/{attachment_id}")
    with app.app_context():
        from datetime import timedelta

        from trash import purge_deleted
        assert purge_deleted(older_than=timedelta(0)) == 1
    assert not file_path.exists()


def test_purging_an_entry_unlinks_its_files_and_drops_its_embedding(authed_client, app):
    """The database does this (ON DELETE), so foreign keys must be on."""
    from datetime import UTC, datetime, timedelta

    from models import Event, EventEmbedding
    from trash import purge_deleted

    attachment_id = _upload(authed_client, 2026, 5, 11).get_json()["attachment"]["id"]
    with app.app_context():
        event = Event(name="Lunch", start_time=datetime(2026, 5, 11, 12), deleted_at=datetime(2026, 1, 1, tzinfo=UTC))
        db.session.add(event)
        db.session.flush()
        db.session.add(EventEmbedding(event_id=event.id, embedding=b"x", model="m", source_hash="h"))
        attachment = db.session.get(Attachment, attachment_id)
        attachment.event_id = event.id
        db.session.commit()
        assert purge_deleted(older_than=timedelta(0)) == 1
        db.session.expire_all()
        assert db.session.get(Attachment, attachment_id).event_id is None
        assert EventEmbedding.query.count() == 0


def test_attachment_ownership_blocks_other_user(authed_client, app, client):
    upload = _upload(authed_client, 2026, 5, 11)
    attachment_id = upload.get_json()["attachment"]["id"]

    with app.app_context():
        db.session.add(User(username="mallory", password_hash=generate_password_hash("pw")))
        db.session.commit()

    other = app.test_client()
    other.post("/auth/login", data={"username": "mallory", "password": "pw"})
    assert other.get(f"/attachments/{attachment_id}").status_code == 404
    assert other.delete(f"/attachments/{attachment_id}").status_code == 404


def test_clearing_mood_keeps_daily_log_when_attachment_present(authed_client, app):
    authed_client.post("/mood/update", json={
        "year": 2026, "month": 5, "day": 11, "color": "rgb(46, 204, 113)",
    })
    _upload(authed_client, 2026, 5, 11)
    cleared = authed_client.post("/mood/update", json={
        "year": 2026, "month": 5, "day": 11, "color": None,
    })
    assert cleared.status_code == 200
    listed = day_files(authed_client)
    assert len(listed["attachments"]) == 1


def test_entry_validation_messages(authed_client):
    """Bad entries get a 400 with a message fit to show the user."""
    base = {"name": "Walk", "start_date": "2026-10-10", "end_date": "2026-10-10"}
    r = authed_client.post("/events/", json={**base, "name": "  "})
    assert r.status_code == 400 and r.json["message"] == "Give this entry a name."
    r = authed_client.post("/events/", json={**base, "start_time": "18:00", "end_time": "09:00"})
    assert r.status_code == 400 and r.json["message"] == "The end is before the start."
    r = authed_client.post("/events/", json={**base, "start_date": "10/10/2026"})
    assert r.status_code == 400 and "doesn't look right" in r.json["message"]
    r = authed_client.post("/events/", json={**base, "start_date": "10-10-2026"})
    assert r.status_code == 400 and "doesn't look right" in r.json["message"]
    assert authed_client.post("/events/", json=base).status_code == 200


def test_editing_an_entry_cannot_strand_its_moments(authed_client):
    trip = {"name": "Trip", "start_date": "2026-10-03", "end_date": "2026-10-05"}
    authed_client.post("/events/", json=trip)
    event = authed_client.get("/events/?year=2026&month=10&day=3").json["events"][0]
    authed_client.post(f"/events/{event['id']}/subevents", json={
        "name": "Hike", "start_date": "2026-10-04", "start_time": "10:00",
        "end_date": "2026-10-04", "end_time": "12:00"})
    shorter = {**trip, "end_date": "2026-10-03"}
    r = authed_client.put(f"/events/{event['id']}", json=shorter)
    assert r.status_code == 400 and "Hike" in r.json["message"]


def test_oversized_upload_says_so(authed_client, app):
    app.config["MAX_CONTENT_LENGTH"] = 1024
    import io
    form = {"year": "2026", "month": "10", "day": "6",
            "file": (io.BytesIO(b"0" * 4096), "big.jpg")}
    r = authed_client.post("/attachments", data=form, content_type="multipart/form-data")
    assert r.status_code == 413
    assert r.json["message"].startswith("That file is over")


def test_day_carries_mood_and_marker_and_undo_info(authed_client):
    day = {"year": 2026, "month": 10, "day": 7}
    r = authed_client.post("/mood/update", json={**day, "mood": "good"})
    assert r.json["previous"] is None
    r = authed_client.post("/mood/update", json={**day, "mood": "low"})
    assert r.json["previous"] == "good"          # what Undo restores
    authed_client.post("/mood/marker/toggle", json=day)
    got = authed_client.get("/events/?year=2026&month=10&day=7").json
    assert got["mood"] == "low" and got["has_marker"] is True
    r = authed_client.post("/mood/update", json={**day, "mood": "meh"})
    assert r.status_code == 400 and "five" in r.json["message"]



def test_delete_entry_is_undoable_and_hidden_everywhere(authed_client, app):
    authed_client.post("/events/", json={"name": "Trip", "start_date": "2026-10-03",
                                         "end_date": "2026-10-05", "notes": "midges"})
    event = authed_client.get("/events/?year=2026&month=10&day=3").json["events"][0]
    authed_client.post(f"/events/{event['id']}/subevents", json={
        "name": "Hike", "start_date": "2026-10-04", "end_date": "2026-10-04"})
    assert authed_client.delete(f"/events/{event['id']}").status_code == 200
    assert authed_client.get("/events/?year=2026&month=10&day=3").json["events"] == []
    assert authed_client.get("/month?year=2026&month=10").json["events"] == []

    assert authed_client.post(f"/events/{event['id']}/restore").status_code == 200
    back = authed_client.get("/events/?year=2026&month=10&day=4").json["events"]
    assert [e["name"] for e in back] == ["Trip"] and back[0]["subevents"][0]["name"] == "Hike"


def test_delete_moment_is_undoable(authed_client):
    authed_client.post("/events/", json={"name": "Day", "start_date": "2026-10-03",
                                         "end_date": "2026-10-03"})
    event = authed_client.get("/events/?year=2026&month=10&day=3").json["events"][0]
    authed_client.post(f"/events/{event['id']}/subevents", json={
        "name": "Lunch", "start_date": "2026-10-03", "end_date": "2026-10-03"})
    sub = authed_client.get("/events/?year=2026&month=10&day=3").json["events"][0]["subevents"][0]
    authed_client.delete(f"/events/subevents/{sub['id']}")
    day = authed_client.get("/events/?year=2026&month=10&day=3").json
    assert day["events"][0]["subevents"] == []
    authed_client.post(f"/events/subevents/{sub['id']}/restore")
    subs = authed_client.get("/events/?year=2026&month=10&day=3").json["events"][0]["subevents"]
    assert [s["name"] for s in subs] == ["Lunch"]


def test_clearing_mood_keeps_a_day_with_only_deleted_attachments(authed_client, app):
    """The day record must survive so a deleted attachment can still be restored."""
    upload = _upload(authed_client, 2026, 5, 12)
    attachment_id = upload.get_json()["attachment"]["id"]
    authed_client.post("/mood/update", json={"year": 2026, "month": 5, "day": 12, "mood": "good"})
    authed_client.delete(f"/attachments/{attachment_id}")
    authed_client.post("/mood/update", json={"year": 2026, "month": 5, "day": 12, "mood": None})
    assert authed_client.post(f"/attachments/{attachment_id}/restore").status_code == 200


def test_streak_counts_from_yesterday_until_today_is_logged(authed_client):
    from datetime import date, timedelta
    today = date.fromisoformat(authed_client.get("/stats/data").json["range_end"])
    for back in (1, 2, 3):
        d = today - timedelta(days=back)
        authed_client.post("/mood/update", json={"year": d.year, "month": d.month, "day": d.day,
                                                 "mood": "okay"})
    tiles = authed_client.get("/stats/data").json["tiles"]
    assert tiles["current_streak"] == 3
    authed_client.post("/mood/update", json={"year": today.year, "month": today.month,
                                             "day": today.day, "mood": "good"})
    tiles = authed_client.get("/stats/data").json["tiles"]
    assert tiles["current_streak"] == 4


def test_month_attachments_by_day(authed_client):
    _upload(authed_client, 2026, 5, 11)
    _upload(authed_client, 2026, 5, 20)
    got = authed_client.get("/month?year=2026&month=5").json["attachments"]
    assert sorted(got) == ["11", "20"] and got["11"][0]["filename"]



def test_only_photos_and_pdfs_are_accepted(authed_client):
    r = _upload(authed_client, 2026, 5, 11, filename="page.html", mime="text/html",
                content=b"<script>alert(1)</script>")
    assert r.status_code == 415 and "photos and PDFs" in r.json["message"]
    r = _upload(authed_client, 2026, 5, 11, filename="fake.png", mime="image/png",
                content=b"not really a png")
    assert r.status_code == 400
    r = _upload(authed_client, 2026, 5, 11, filename="ticket.pdf", mime="application/pdf",
                content=b"%PDF-1.4 minimal")
    att = r.json["attachment"]
    assert r.status_code == 200 and att["is_image"] is False and att["ratio"] is None


def test_heic_becomes_jpeg_with_a_thumbnail(authed_client):
    import pillow_heif
    from PIL import Image
    pillow_heif.register_heif_opener()
    buf = BytesIO()
    Image.new("RGB", (900, 1200), (90, 120, 160)).save(buf, "HEIF")
    r = _upload(authed_client, 2026, 5, 13, filename="IMG_4021.HEIC", mime="image/heic",
                content=buf.getvalue())
    att = r.json["attachment"]
    assert att["filename"] == "IMG_4021.jpg" and att["mime_type"] == "image/jpeg"
    assert att["ratio"] == 0.75                      # its shape, for its tile in the mosaic
    full = authed_client.get(f"/attachments/{att['id']}")
    assert full.headers["Content-Type"] == "image/jpeg"
    assert full.headers["X-Content-Type-Options"] == "nosniff"
    thumb = authed_client.get(f"/attachments/{att['id']}/thumb")
    assert thumb.status_code == 200
    assert max(Image.open(BytesIO(thumb.data)).size) <= 480


def test_caption_and_link_to_entry(authed_client):
    authed_client.post("/events/", json={"name": "Concert", "start_date": "2026-05-11",
                                         "end_date": "2026-05-11"})
    event_id = authed_client.get("/events/?year=2026&month=5&day=11").json["events"][0]["id"]
    att_id = _upload(authed_client, 2026, 5, 11).json["attachment"]["id"]
    r = authed_client.patch(f"/attachments/{att_id}",
                            json={"caption": " Ticket ", "event_id": event_id})
    updated = r.json["attachment"]
    assert updated["caption"] == "Ticket" and updated["event_id"] == event_id
    listed = day_files(authed_client)["attachments"][0]
    assert listed["caption"] == "Ticket" and listed["event_id"] == event_id
    r = authed_client.patch(f"/attachments/{att_id}", json={"event_id": None})
    assert r.json["attachment"]["event_id"] is None


def test_mood_with_people_and_places(authed_client):
    """Days with Sam are 'great', days with Lea 'low': each set against the overall average."""
    from datetime import date, timedelta
    today = date.today()
    for i in range(1, 7):
        d = today - timedelta(days=i)
        sam = i <= 3
        authed_client.post("/mood/update", json={"year": d.year, "month": d.month, "day": d.day,
                                                 "mood": "great" if sam else "low"})
        authed_client.post("/events/", json={
            "name": "Walk", "start_date": d.isoformat(), "end_date": d.isoformat(),
            "with_who": "Sam" if sam else "Lea, Jonas", "where": "Leith" if sam else "Home"})
    mw = authed_client.get("/stats/data").json["mood_with"]
    assert mw["overall"] == 3.5
    people = {p["name"]: p for p in mw["people"]}
    sam = people["Sam"]
    assert sam["avg"] == 5 and sam["delta"] == 1.5 and sam["days"] == 3
    assert people["Lea"]["delta"] == -1.5 and people["Jonas"]["days"] == 3
    assert [p["name"] for p in mw["places"]] == ["Leith", "Home"]


def test_stats_for_a_past_year(authed_client):
    authed_client.post("/mood/update", json={"year": 2024, "month": 3, "day": 5, "mood": "good"})
    data = authed_client.get("/stats/data?year=2024").json
    assert data["range_start"] == "2024-01-01" and data["range_end"] == "2024-12-31"
    assert data["tiles"]["logged"] == 1 and data["tiles"]["current_streak"] is None
    assert 2024 in data["years"]


def test_stats_days_carry_their_marks(authed_client):
    authed_client.post("/mood/update", json={"year": 2026, "month": 5, "day": 11, "mood": "good"})
    authed_client.post("/mood/marker/toggle", json={"year": 2026, "month": 5, "day": 11})
    _upload(authed_client, 2026, 5, 11)
    _upload(authed_client, 2026, 5, 12)
    days = {d["d"]: d for d in authed_client.get("/stats/data?year=2026").json["days"]}
    marks = {d: (days[d]["marker"], days[d]["photo"]) for d in ("2026-05-11", "2026-05-12", "2026-05-13")}
    assert marks == {"2026-05-11": (True, True), "2026-05-12": (False, True), "2026-05-13": (False, False)}


def test_export_everything(authed_client):
    import json
    import zipfile
    authed_client.post("/events/", json={"name": "Concert", "start_date": "2026-05-11",
                                         "end_date": "2026-05-11", "with_who": "Sam",
                                         "notes": "Loud."})
    authed_client.post("/mood/update", json={"year": 2026, "month": 5, "day": 11, "mood": "great"})
    _upload(authed_client, 2026, 5, 11, filename="ticket.png")
    _upload(authed_client, 2026, 5, 11, filename="ticket.png")   # same name twice
    r = authed_client.get("/export")
    assert r.status_code == 200 and r.headers["Content-Type"] == "application/zip"
    z = zipfile.ZipFile(BytesIO(r.data))
    names = set(z.namelist())
    assert {"entries.json", "diary.md", "attachments/2026-05-11/ticket.png",
            "attachments/2026-05-11/ticket (2).png"} <= names
    day = json.loads(z.read("entries.json"))["days"][0]
    assert day["mood"] == "Great" and day["entries"][0]["name"] == "Concert"
    assert "## Mon 11 May 2026 · Great" in z.read("diary.md").decode()


def test_the_exported_diary_keeps_entry_times(authed_client):
    import zipfile
    authed_client.post("/events/", json={"name": "Dinner", "start_date": "2026-03-10", "start_time": "19:00",
                                         "end_date": "2026-03-10", "end_time": "21:00"})
    authed_client.post("/events/", json={"name": "Moving day", "start_date": "2026-03-10", "end_date": "2026-03-10"})
    diary = zipfile.ZipFile(BytesIO(authed_client.get("/export").data)).read("diary.md").decode()
    assert "### 19:00–21:00 Dinner" in diary
    assert "### Moving day" in diary   # all day: no clock


def test_month_holds_entries_that_reach_into_it(authed_client):
    authed_client.post("/events/", json={"name": "Trip", "start_date": "2026-04-29", "end_date": "2026-05-04"})
    authed_client.post("/events/", json={"name": "Later", "start_date": "2026-06-01"})
    assert [e["name"] for e in authed_client.get("/month?year=2026&month=5").json["events"]] == ["Trip"]


def test_receipts_go_to_the_entry_their_time_falls_in(authed_client):
    """Two entries on a day: a receipt goes to the one the time the scanner read
    on it falls in (or an hour after it ends: the bill), also when the entry is
    written afterwards. One at neither, or with no time, stays for you."""
    for name, start, end in (("Lunch", "12:30", "13:30"), ("Dinner", "19:00", "21:00")):
        authed_client.post("/events/", json={"name": name, "start_date": "2026-05-11", "start_time": start,
                                             "end_date": "2026-05-11", "end_time": end})
    events = {e["name"]: e["id"] for e in authed_client.get("/events/?year=2026&month=5&day=11").json["events"]}

    def upload(**extra):
        data = {"year": 2026, "month": 5, "day": 11, "file": (BytesIO(_png()), "receipt.png", "image/png"), **extra}
        return authed_client.post("/attachments", data=data, content_type="multipart/form-data").json["attachment"]

    bill = upload(time="21:10")                                             # just after dinner ended
    assert bill["event_id"] == events["Dinner"] and bill["time"] == "21:10"
    assert upload(time="1245")["event_id"] == events["Lunch"]
    assert upload(time="13:40")["event_id"] == events["Lunch"]
    assert upload(time="14:20")["event_id"] is None                          # well after lunch: not lunch's
    assert upload(time="1905")["event_id"] == events["Dinner"]
    assert upload(time="2575")["time"] is None                               # not a time: stays on the day
    assert upload(time="16:00")["event_id"] is None                          # between the two: yours to choose
    untimed = upload()
    assert untimed["event_id"] is None and untimed["time"] is None

    # Written afterwards: a receipt already there joins the entry its time falls in.
    loose = upload(time="09:10")
    assert loose["event_id"] is None
    authed_client.post("/events/", json={"name": "Breakfast", "start_date": "2026-05-11", "start_time": "09:00",
                                         "end_date": "2026-05-11", "end_time": "09:45"})
    listed = {a["id"]: a for a in day_files(authed_client)["attachments"]}
    assert listed[loose["id"]]["event_id"] not in (None, events["Lunch"], events["Dinner"])
    assert listed[untimed["id"]]["event_id"] is None                         # no time: stays on the day


def test_the_days_only_entry_takes_only_the_receipts_its_time_holds(authed_client):
    """The day's only entry is 11-12; a receipt the scanner read 12:44 on isn't
    its (it was attached before, being the only one), and nor is one without a time."""
    authed_client.post("/events/", json={"name": "Coffee", "start_date": "2026-05-12", "start_time": "11:00",
                                         "end_date": "2026-05-12", "end_time": "12:00"})
    data = {"year": 2026, "month": 5, "day": 12, "time": "12:44", "file": (BytesIO(_png()), "r.png", "image/png")}
    assert (
        authed_client.post("/attachments", data=data, content_type="multipart/form-data").json["attachment"]["event_id"]
        is None
    )
    assert _upload(authed_client, 2026, 5, 12).json["attachment"]["event_id"] is None      # no time: stays on the day
