-- A frame's community, kept on the frame.
--
-- Until now every answer about a frame found its community with a subquery per
-- row (communities.head_frame = coalesce(community_root, id)): 200 000 of them
-- for the whole wall. Now frames.community holds it, and two triggers keep it
-- right:
--   * a frame that joins a group at its hold (community_root set) takes the
--     group's community, if the group has one already;
--   * a community founded on a head writes its id on the head and on every
--     member, holds included.
-- Same answer as the subquery, for every frame and every status.
alter table frames add column community bigint references communities (id) on delete set null;

update frames f set community = c.id
from communities c
where c.head_frame = coalesce(f.community_root, f.id);

create function frame_community() returns trigger language plpgsql as $$
begin
  new.community := null;
  if new.community_root is not null then
    -- A community being founded on this head right now holds the head's row
    -- (community_frames below): wait for it, then read it. Without the wait
    -- the two could miss each other and the frame would stay without it.
    perform 1 from frames where id = new.community_root for share;
    select c.id into new.community from communities c where c.head_frame = new.community_root;
  end if;
  return new;
end $$;

create trigger frames_community before insert or update of community_root on frames
  for each row execute function frame_community();

create function community_frames() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    update frames set community = null where community = old.id;
  end if;
  -- Lock the head first, in its own statement: a member held at this moment
  -- either waits for us (frame_community) or is in by the time the update
  -- below takes its snapshot.
  perform 1 from frames where id = new.head_frame for no key update;
  update frames set community = new.id
  where id = new.head_frame or community_root = new.head_frame;
  return null;
end $$;

create trigger communities_frames after insert or update of head_frame on communities
  for each row execute function community_frames();
