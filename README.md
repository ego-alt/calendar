# Calendar

A personal life log: how each day felt, what happened, and the receipts that go with it. A mood mosaic in a gruvbox terminal logbook.

![Calendar](images/calendar-2026-10.png)

![On a phone: month, day, year, diary, stats and search](images/calendar-phone-2026-10.png)

## What it does

- **The month**: each day a tile tinted by its mood, its corner folded by how much you wrote, a notch for a photo.
- **The day** (tap one): mood, a note, a private marker, entries with times, people, places and moments, and photos or PDFs. Drafts are kept; names you've used are suggested.
- **Year and Diary** drawers (`y`, `d`), **Stats** (mood over time, by weekday, person and place), and on-device **search** by meaning, words, dates, people, places or moods.
- Deletes wait 30 days in the trash; the whole diary exports as a zip from Stats. Installable, offline for days you've opened. `?` lists the shortcuts.

## Run it

```bash
uv sync
uv run flask --app app:create_app db upgrade
uv run flask --app app:create_app run --port 8001
```

On an Intel Mac `uv sync` fails: the locked `onnxruntime` has no wheel for it.

Tests: `uv run pytest` and `uvx ruff@0.9.7 check .` Commands, each as `uv run flask --app app:create_app <command>`: `reindex` (search), `purge-deleted`, `db migrate -m "…"` after editing `models.py`. Search settings: `SEARCH_DENSE_MIN_SCORE` (default `0.6`), `FASTEMBED_CACHE_PATH`.

Served at `/calendar/` behind the [dashboard](../dashboard)'s nginx (`AUTH_PROXY_HEADER=X-Forwarded-User`, `APPLICATION_ROOT=/calendar`; leave both unset to run alone). Commits to `master` that pass CI deploy to the Pi. The database is `instance/events.db`; migrations run when the container starts.

## Receipts from Capture

`POST /attachments` takes `file` (image or PDF, up to 10 MB; HEIC becomes JPEG), `year`, `month`, `day`, and optionally `time` as `HHmm`. A receipt with a time joins the timed entry it falls in (±15 minutes; an entry without an end counts as two hours); anything else stays on its day. Receipts already there join an entry when it's written or its time changes.
