from datetime import datetime

from flask import Blueprint, jsonify, redirect, render_template, request, url_for
from flask_login import current_user
from sqlalchemy.orm import selectinload

from models import DailyLog, Event
from utils import get_year_data

from ._helpers import json_login_required
from .attachments import attachment_payload
from .events import entry_payload, retrieve_events_within_range

index_blueprint = Blueprint("index_routes", __name__)


@index_blueprint.route("/")
def index():
    """The whole app is one page, the same for everyone signed in: what it shows
    is read from here as JSON (static/js/data.js)."""
    return render_template("index.html")


@index_blueprint.route("/stats")
@index_blueprint.route("/search")
def view():
    """Links straight to a view: the page opens it by its address (shell.js)."""
    if not current_user.is_authenticated:
        return redirect(url_for("index_routes.index"))
    return render_template("index.html")


@index_blueprint.route("/month")
@json_login_required
def month():
    """All of a month: the grid, its days and the diary are drawn from this one answer."""
    year, month = int(request.args["year"]), int(request.args["month"])
    start = datetime(year, month, 1)
    end = datetime(year + 1, 1, 1) if month == 12 else datetime(year, month + 1, 1)
    logs = (
        DailyLog.query.options(selectinload(DailyLog.attachments))
        .filter(
            DailyLog.user_id == current_user.id,
            DailyLog.date >= start.date(), DailyLog.date < end.date(),
        )
        .order_by(DailyLog.date)
        .all()
    )
    events = retrieve_events_within_range(start, end)
    return jsonify({
        "user": current_user.id,
        "first_run": not logs and not events and _nothing_logged(),
        "moods": {log.date.day: log.mood_key for log in logs if log.mood_key},
        "marked": [log.date.day for log in logs if log.has_marker],
        "notes": {log.date.day: log.note for log in logs if log.note},
        "attachments": {
            log.date.day: [attachment_payload(a) for a in log.attachments]
            for log in logs if log.attachments
        },
        "events": [entry_payload(e) for e in events],
    })


def _nothing_logged():
    return not any(m.query.filter_by(user_id=current_user.id).first() for m in (DailyLog, Event))


@index_blueprint.route("/get_year")
@json_login_required
def get_year():
    year = int(request.args["year"])
    return jsonify({"status": "success", "year": year, "months": get_year_data(year, current_user.id)})
