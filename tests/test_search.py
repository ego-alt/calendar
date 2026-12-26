import hashlib

import numpy as np
import pytest
from werkzeug.security import generate_password_hash

import search_index
from models import User, db


@pytest.fixture(autouse=True)
def stub_embeddings(monkeypatch):
    """Deterministic embeddings so tests never load/download the ONNX model."""

    def fake_embed(texts):
        out = []
        for text in texts:
            digest = hashlib.sha256(text.encode()).digest()
            # Centered so distinct texts score ~0 cosine and identical texts ~1,
            # mirroring how a real model separates matches from non-matches.
            vec = np.frombuffer(digest, dtype=np.uint8).astype(np.float32) - 128.0
            norm = float(np.linalg.norm(vec))
            if norm:
                vec = vec / norm
            out.append(vec.astype(np.float32))
        return out

    monkeypatch.setattr(search_index, "embed_texts", fake_embed)
    monkeypatch.setattr(search_index, "embed_query", lambda text: fake_embed([text])[0])


def _make_event(client, name, day=11, **fields):
    resp = client.post("/events", json={
        "name": name,
        "start_date": f"2026-05-{day:02d}",
        "start_time": "14:00",
        "end_date": f"2026-05-{day:02d}",
        "end_time": "15:00",
        **fields,
    })
    assert resp.status_code == 200


def test_search_data_requires_auth(client):
    assert client.get("/search/data?q=coffee").status_code == 401


def test_search_page_renders_for_authed(authed_client):
    html = authed_client.get("/search").get_data(as_text=True)
    assert 'id="searchView"' in html
    assert 'INITIAL_PANE = "search"' in html
    assert 'INITIAL_VIEW = "calendar"' in html


def test_search_page_redirects_anon(client):
    resp = client.get("/search")
    assert resp.status_code == 302


def test_search_finds_and_ranks_by_text(authed_client):
    _make_event(authed_client, "Coffee with Sam", where="Blue Bottle", notes="monthly catch-up")
    _make_event(authed_client, "Dentist appointment", day=12)

    results = authed_client.get("/search/data?q=coffee").get_json()["results"]
    assert results[0]["name"] == "Coffee with Sam"  # best match first
    assert "Dentist appointment" not in [r["name"] for r in results]


def test_search_filter_by_who(authed_client):
    _make_event(authed_client, "Lunch", with_who="Alex")
    _make_event(authed_client, "Lunch", day=12, with_who="Sam")

    results = authed_client.get("/search/data?who=Alex").get_json()["results"]
    assert len(results) == 1
    assert results[0]["with_who"] == "Alex"


def test_search_filter_by_date_range(authed_client):
    _make_event(authed_client, "Early", day=5)
    _make_event(authed_client, "Late", day=25)

    results = authed_client.get("/search/data?from=2026-05-20&to=2026-05-31").get_json()["results"]
    assert [r["name"] for r in results] == ["Late"]


def test_search_scoped_to_user(authed_client, app):
    _make_event(authed_client, "Secret meeting", notes="confidential")

    with app.app_context():
        db.session.add(User(username="mallory", password_hash=generate_password_hash("pw")))
        db.session.commit()
    other = app.test_client()
    other.post("/auth/login", data={"username": "mallory", "password": "pw"})

    assert other.get("/search/data?q=secret").get_json()["results"] == []


def test_search_natural_language_date(authed_client):
    _make_event(authed_client, "Dinner", day=16)
    _make_event(authed_client, "Brunch", day=20)

    res = authed_client.get("/search/data?q=what happened on 16 May 2026").get_json()
    assert [r["name"] for r in res["results"]] == ["Dinner"]
    assert "16 May 2026" in res["parsed"]["labels"]


def test_search_nl_date_with_content(authed_client):
    _make_event(authed_client, "Dinner", day=16)
    _make_event(authed_client, "Standup", day=16)

    names = [r["name"] for r in authed_client.get(
        "/search/data?q=dinner on 16 May 2026").get_json()["results"]]
    assert names == ["Dinner"]  # date scopes the day, "dinner" picks the entry


def test_explicit_dates_override_nl_query(authed_client):
    _make_event(authed_client, "Dinner", day=16)
    _make_event(authed_client, "Brunch", day=20)

    res = authed_client.get(
        "/search/data?q=16 May 2026&from=2026-05-20&to=2026-05-20").get_json()
    assert [r["name"] for r in res["results"]] == ["Brunch"]
    assert res["parsed"]["labels"] == []  # router date not applied → no chip


def test_search_fts_stemming(authed_client):
    _make_event(authed_client, "Run")
    _make_event(authed_client, "Dentist", day=12)

    # "running" stems to "run" and matches the "Run" entry via FTS.
    results = authed_client.get("/search/data?q=running").get_json()["results"]
    assert [r["name"] for r in results] == ["Run"]


def test_search_routes_who_from_text(authed_client):
    _make_event(authed_client, "Coffee", with_who="Mom")
    _make_event(authed_client, "Coffee", day=12, with_who="Sarah")

    res = authed_client.get("/search/data?q=coffee with Mom").get_json()
    assert [r["with_who"] for r in res["results"]] == ["Mom"]
    assert "with Mom" in res["parsed"]["labels"]


def test_search_who_conjunction(authed_client):
    _make_event(authed_client, "Lunch", with_who="Mom, Dad")  # joint
    _make_event(authed_client, "Coffee", day=12, with_who="Mom")
    _make_event(authed_client, "Walk", day=13, with_who="Dad")

    # "and" → only the entry where with_who contains both
    res_and = authed_client.get("/search/data?q=with Mom and Dad").get_json()
    assert [r["name"] for r in res_and["results"]] == ["Lunch"]
    assert "with Mom, Dad" in res_and["parsed"]["labels"]

    # "or" → any of them
    res_or = authed_client.get("/search/data?q=Mom or Dad").get_json()
    assert sorted(r["name"] for r in res_or["results"]) == ["Coffee", "Lunch", "Walk"]


def test_search_reflects_edits_and_deletes(authed_client):
    _make_event(authed_client, "Standup", notes="status update")
    event_id = authed_client.get("/events?year=2026&month=5&day=11").get_json()["events"][0]["id"]

    # not yet present
    assert authed_client.get("/search/data?q=retrospective").get_json()["results"] == []

    authed_client.put(f"/events/{event_id}", json={
        "name": "Standup",
        "start_date": "2026-05-11", "start_time": "14:00",
        "end_date": "2026-05-11", "end_time": "15:00",
        "notes": "sprint retrospective",
    })
    hit = authed_client.get("/search/data?q=retrospective").get_json()["results"]
    assert hit[0]["id"] == event_id

    authed_client.delete(f"/events/{event_id}")
    assert authed_client.get("/search/data?q=retrospective").get_json()["results"] == []


def test_results_say_when_there_are_more_and_carry_mood(authed_client):
    for i in range(1, 4):
        authed_client.post("/events/", json={"name": f"Swim {i}", "start_date": f"2026-04-0{i}",
                                             "end_date": f"2026-04-0{i}", "notes": "pool swim"})
    authed_client.post("/mood/update", json={"year": 2026, "month": 4, "day": 1, "mood": "great"})
    res = authed_client.get("/search/data?where=&q=&from=2026-04-01&to=2026-04-03&limit=2").json
    assert len(res["results"]) == 2 and res["more"] is True
    res = authed_client.get("/search/data?from=2026-04-01&to=2026-04-03&limit=5").json
    assert res["more"] is False
    by_name = {r["name"]: r for r in res["results"]}
    assert by_name["Swim 1"]["mood"]["name"] == "Great" and by_name["Swim 2"]["mood"] is None


def test_words_still_find_entries_when_the_model_cant_run(authed_client, monkeypatch):
    """Out of memory, or not installed: the word index doesn't depend on it."""
    def broken(*_):
        raise RuntimeError("model unavailable")
    monkeypatch.setattr(search_index, "embed_texts", broken)
    monkeypatch.setattr(search_index, "embed_query", broken)
    _make_event(authed_client, "Dinner at the harbour")
    resp = authed_client.get("/search/data?q=harbour")
    assert resp.status_code == 200
    assert [r["name"] for r in resp.get_json()["results"]] == ["Dinner at the harbour"]


def test_the_model_is_let_go_when_idle_and_loaded_again_when_needed(monkeypatch):
    """The model is loaded on first use and released after MODEL_IDLE unused, its memory
    handed back; the next use loads it again. (fastembed is stood in for: the release
    logic is what's tested, not the model.)"""
    import sys
    import types

    loads = []

    class FakeModel:
        def __init__(self, **kwargs):
            loads.append(kwargs["model_name"])

    monkeypatch.setitem(sys.modules, "fastembed", types.SimpleNamespace(TextEmbedding=FakeModel))
    monkeypatch.setattr(search_index, "MODEL_IDLE", 0)          # no idle thread in the test
    monkeypatch.setattr(search_index, "_model", None)
    clock = [1000.0]
    monkeypatch.setattr(search_index.time, "monotonic", lambda: clock[0])

    first = search_index._get_model()
    assert search_index._get_model() is first and len(loads) == 1
    clock[0] += 599
    assert search_index.release_model(600) is False              # used 599 s ago: kept
    clock[0] += 2
    assert search_index.release_model(600) is True               # 601 s: let go
    assert search_index._model is None
    assert search_index.release_model(600) is False              # nothing left to let go
    assert search_index._get_model() is not first and len(loads) == 2
