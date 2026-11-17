"""attachments: a photo's shape, so its tile in the mosaic is that shape

Photos already attached have it read off their preview, or where there's no
preview yet off the photo's header, turned by its EXIF orientation: no photo is
decoded, so the Pi's small memory isn't asked for much as the app starts.

Revision ID: a1d4e7c2b9f3
Revises: e5f6a7b8c9d0
Create Date: 2026-11-18

"""
import pathlib

from alembic import op
import sqlalchemy as sa
from flask import current_app


revision = 'a1d4e7c2b9f3'
down_revision = 'e5f6a7b8c9d0'
branch_labels = None
depends_on = None


ORIENTATION = 0x0112
TURNED = {5, 6, 7, 8}   # EXIF orientations that turn a photo a quarter, so width and height swap


def _ratio(folder, stored_name):
    """A photo's width / height the right way up, or None if it can't be read."""
    from PIL import Image

    thumb = folder / "thumbs" / (pathlib.Path(stored_name).stem + ".jpg")
    try:
        if thumb.exists():   # made turned the right way up
            with Image.open(thumb) as img:
                return round(img.width / img.height, 3)
        with Image.open(folder / stored_name) as img:   # the header only
            w, h = img.size
            if img.getexif().get(ORIENTATION) in TURNED:
                w, h = h, w
            return round(w / h, 3)
    except Exception:  # noqa: BLE001 — a photo that can't be read keeps the default tile
        return None


def upgrade():
    with op.batch_alter_table('attachments', schema=None) as batch_op:
        batch_op.add_column(sa.Column('ratio', sa.Float(), nullable=True))
    conn = op.get_bind()
    folder = pathlib.Path(current_app.config["ATTACHMENT_DIR"])
    photos = conn.execute(sa.text(
        "SELECT id, stored_name FROM attachments WHERE mime_type LIKE 'image/%'")).fetchall()
    for attachment_id, stored_name in photos:
        ratio = _ratio(folder, stored_name)
        if ratio:
            conn.execute(sa.text("UPDATE attachments SET ratio = :r WHERE id = :a"),
                         {"r": ratio, "a": attachment_id})


def downgrade():
    with op.batch_alter_table('attachments', schema=None) as batch_op:
        batch_op.drop_column('ratio')
