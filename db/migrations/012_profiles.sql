-- Public profiles.
--
-- An owner key may publish one profile: a handle (/p/?u=<handle>), a name, a
-- short bio and the frames it shows. A profile is opt-in: without one, frames
-- stay as anonymous as before and nothing ties one frame to another.
-- Deleting the profile takes it down; the frames stay on the wall.
create table profiles (
  owner_id    bigint primary key references owners (id) on delete cascade,
  handle      text not null unique constraint profiles_handle check (handle ~ '^[a-z0-9_]{3,24}$'),
  name        text not null constraint profiles_name check (char_length(name) between 1 and 40),
  bio         text not null default '' constraint profiles_bio check (char_length(bio) <= 160),
  -- Its picture: the photo of one of the owner's frames (null: the newest shown frame's).
  photo_frame bigint references frames (id) on delete set null,
  -- Frames of the owner that the profile does not show (and whose cards don't link to it).
  hidden      bigint[] not null default '{}',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
