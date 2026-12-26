from flask import Blueprint, jsonify, request
from flask_login import current_user

from utils import get_stats_data

from ._helpers import current_user_id

stats_blueprint = Blueprint("stats", __name__)


@stats_blueprint.route("/stats/data")
def stats_data():
    # JSON the Stats view fetches on open, so switching to it never reloads.
    if not current_user.is_authenticated:
        return jsonify({"error": "Please sign in again."}), 401
    year = request.args.get("year", type=int)
    return jsonify(get_stats_data(current_user_id(), year=year))
