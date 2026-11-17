import sqlite3
from datetime import UTC

from flask_login import UserMixin
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import DateTime
from sqlalchemy import event as sa_event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, with_loader_criteria
from sqlalchemy.sql import func
from sqlalchemy.types import TypeDecorator
from werkzeug.security import check_password_hash, generate_password_hash

db = SQLAlchemy()


class UtcDateTime(TypeDecorator):
    """A moment (when a row was made, changed or deleted): stored as naive UTC
    and always read back as aware UTC, so code never mixes the two. An entry's
    or a receipt's own time is a time on the clock as written, not a moment, so
    it stays a plain DateTime (tests/test_timestamps.py lists those)."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("UtcDateTime needs an aware datetime, not a naive one")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


@sa_event.listens_for(Engine, "connect")
def _foreign_keys_on(dbapi_connection, _record):
    """SQLite ignores foreign keys (ON DELETE included) unless each connection
    asks. Migrations turn them off again (migrations/env.py)."""
    if isinstance(dbapi_connection, sqlite3.Connection):
        dbapi_connection.execute("PRAGMA foreign_keys=ON")


class User(UserMixin, db.Model):
    __tablename__ = "users"

    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String, unique=True, nullable=False)
    password_hash = db.Column(db.String)
    created_at = db.Column(UtcDateTime, server_default=func.now())

    # Relationships
    daily_logs = db.relationship("DailyLog", back_populates="user")
    events = db.relationship("Event", back_populates="user")

    def set_password(self, password):
        self.password_hash = generate_password_hash(password)

    def check_password(self, password):
        if not self.password_hash:
            return False
        return check_password_hash(self.password_hash, password)


class DailyLog(db.Model):
    __tablename__ = "daily_logs"

    id = db.Column(db.Integer, primary_key=True)
    date = db.Column(db.Date, nullable=False)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), nullable=False)
    mood_key = db.Column(db.String, nullable=True)
    has_marker = db.Column(db.Boolean, nullable=False, default=False)
    # A note about the day itself: no name or times, unlike an entry.
    note = db.Column(db.Text, nullable=True)

    # Make date unique per user
    __table_args__ = (db.UniqueConstraint("user_id", "date", name="unique_user_date"),)

    user = db.relationship("User", back_populates="daily_logs")
    attachments = db.relationship(
        "Attachment",
        back_populates="daily_log",
        cascade="all, delete-orphan",
        order_by="Attachment.created_at",
    )


class Attachment(db.Model):
    __tablename__ = "attachments"

    id = db.Column(db.Integer, primary_key=True)
    daily_log_id = db.Column(db.Integer, db.ForeignKey("daily_logs.id"), nullable=False)
    original_filename = db.Column(db.String, nullable=False)
    stored_name = db.Column(db.String, nullable=False, unique=True)
    mime_type = db.Column(db.String, nullable=False)
    size_bytes = db.Column(db.Integer, nullable=False)
    created_at = db.Column(UtcDateTime, server_default=func.now())
    deleted_at = db.Column(UtcDateTime, nullable=True, index=True)  # soft delete (undo)
    caption = db.Column(db.String, nullable=True)
    # The date and time on a receipt, as the scanner read it: links it to its entry.
    receipt_time = db.Column(db.DateTime, nullable=True)
    # A photo's shape (width / height, the right way up): its tile in the mosaic is that shape.
    ratio = db.Column(db.Float, nullable=True)
    # Optional: the entry this receipt/ticket belongs to (else it's the day's).
    event_id = db.Column(
        db.Integer, db.ForeignKey("events.id", ondelete="SET NULL"), nullable=True, index=True
    )

    __table_args__ = (db.Index("ix_attachments_daily_log", "daily_log_id"),)

    daily_log = db.relationship("DailyLog", back_populates="attachments")


class Event(db.Model):
    __tablename__ = "events"

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id"))
    name = db.Column(db.String, nullable=False)
    notes = db.Column(db.String)
    with_who = db.Column(db.String)
    where = db.Column(db.String)

    start_time = db.Column(db.DateTime, nullable=False)
    end_time = db.Column(db.DateTime)

    created_at = db.Column(UtcDateTime, server_default=func.now())
    last_modified = db.Column(UtcDateTime, server_default=func.now(), onupdate=func.now())
    deleted_at = db.Column(UtcDateTime, nullable=True, index=True)  # soft delete (undo)

    __table_args__ = (db.Index("ix_events_user_start", "user_id", "start_time"),)

    user = db.relationship("User", back_populates="events")
    subevents = db.relationship(
        "SubEvent", back_populates="parent_event", cascade="all, delete-orphan"
    )


class EventEmbedding(db.Model):
    """Vector + staleness markers for an event's searchable document.

    Holds only the embedding; all filterable metadata (date, mood, who, where)
    is read live from `events`/`daily_logs` at query time so filters never go
    stale. The companion lexical index is the `event_fts` FTS5 virtual table,
    created in the migration (and idempotently in search_index for tests).
    """

    __tablename__ = "event_embedding"

    event_id = db.Column(
        db.Integer,
        db.ForeignKey("events.id", ondelete="CASCADE"),
        primary_key=True,
    )
    embedding = db.Column(db.LargeBinary, nullable=False)  # float32, L2-normalized
    model = db.Column(db.String, nullable=False)  # producing model id
    source_hash = db.Column(db.String, nullable=False)  # skip re-embedding unchanged text
    updated_at = db.Column(UtcDateTime, server_default=func.now(), onupdate=func.now())


class DayNoteEmbedding(db.Model):
    """The search embedding for a day's note (see EventEmbedding); its lexical
    twin is the `day_note_fts` FTS5 table."""

    __tablename__ = "day_note_embedding"

    daily_log_id = db.Column(
        db.Integer,
        db.ForeignKey("daily_logs.id", ondelete="CASCADE"),
        primary_key=True,
    )
    embedding = db.Column(db.LargeBinary, nullable=False)
    model = db.Column(db.String, nullable=False)
    source_hash = db.Column(db.String, nullable=False)
    updated_at = db.Column(UtcDateTime, server_default=func.now(), onupdate=func.now())


class SubEvent(db.Model):
    __tablename__ = "subevents"

    id = db.Column(db.Integer, primary_key=True)
    event_id = db.Column(db.Integer, db.ForeignKey("events.id"), nullable=False)
    name = db.Column(db.String, nullable=False)
    notes = db.Column(db.String)
    with_who = db.Column(db.String)
    where = db.Column(db.String)

    start_time = db.Column(db.DateTime, nullable=False)
    end_time = db.Column(db.DateTime)

    created_at = db.Column(UtcDateTime, server_default=func.now())
    last_modified = db.Column(UtcDateTime, server_default=func.now(), onupdate=func.now())
    deleted_at = db.Column(UtcDateTime, nullable=True, index=True)  # soft delete (undo)

    __table_args__ = (db.Index("ix_subevents_event_start", "event_id", "start_time"),)

    parent_event = db.relationship("Event", back_populates="subevents")


# Soft-deleted rows are invisible everywhere (calendar, stats, search, and
# relationships such as event.subevents), unless a query opts in with
# .execution_options(include_deleted=True): restore and purge do.
@sa_event.listens_for(Session, "do_orm_execute")
def _hide_deleted(state):
    if (
        state.is_select
        and not state.is_column_load
        and not state.is_relationship_load
        and not state.execution_options.get("include_deleted", False)
    ):
        state.statement = state.statement.options(*(
            with_loader_criteria(model, lambda cls: cls.deleted_at.is_(None), include_aliases=True)
            for model in (Event, SubEvent, Attachment)
        ))
