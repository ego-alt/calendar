"""The page and its static files are kept on the device, one copy per version."""

import re

from assets import static_version


def test_the_page_names_static_files_with_their_version(authed_client):
    html = authed_client.get("/").get_data(as_text=True)
    names = re.findall(r'(?:src|href)="(/static/[^"#]+)', html)
    version = static_version(authed_client.application.static_folder)
    assert names
    assert all(n.endswith(f"?v={version}") for n in names)
    assert "immutable" in authed_client.get(names[0]).headers["Cache-Control"]
    assert "immutable" not in authed_client.get(names[0].split("?")[0]).headers["Cache-Control"]


def test_the_page_holds_nothing_of_yours(authed_client):
    before = authed_client.get("/").data
    authed_client.post("/mood/update", json={"year": 2026, "month": 5, "day": 1, "mood": "good"})
    assert authed_client.get("/").data == before
    assert authed_client.get("/stats").data == authed_client.get("/search").data == before


def test_the_service_worker_has_the_same_version(client):
    response = client.get("/sw.js")
    version = static_version(client.application.static_folder)
    assert f"VERSION = '{version}'" in response.get_data(as_text=True)
    assert response.headers["Cache-Control"] == "no-cache"
