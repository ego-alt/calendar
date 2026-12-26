from flask import Blueprint, jsonify, request
from flask_login import current_user

from utils import get_stats_data

from ._helpers import json_login_required

stats_blueprint = Blueprint("stats", __name__)


@stats_blueprint.route("/stats/data")
@json_login_required
def stats_data():
    return jsonify(get_stats_data(current_user.id, year=request.args.get("year", type=int)))
