-- Photos and story cards can live in object storage (STORAGE=s3, src/adapters/storage.ts).
-- The rows stay here: they say a photo exists and which frames have a card.
--   photos.data null: the bytes are in the bucket as photos/<id>.
--   frame_stories.data null: the card is in the bucket under object_key
--   (a new name each time it is drawn, so caches never serve an old card).
-- With STORAGE empty nothing changes: bytes stay in data.
alter table photos alter column data drop not null;

alter table frame_stories alter column data drop not null;
alter table frame_stories add column object_key text;
alter table frame_stories add constraint frame_stories_somewhere check (data is not null or object_key is not null);
