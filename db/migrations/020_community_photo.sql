-- A community's own picture (owner's request, 27.12.2026): from afar its whole
-- patch on the wall is painted with it. Uploaded like a frame's photo (POST
-- /photos, moderated the same way). Null: the photo of the head's frame.
alter table communities add column photo_key text references photos (id) on delete set null;
