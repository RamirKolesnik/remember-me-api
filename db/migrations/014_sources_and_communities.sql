-- Where a purchase came from, and communities.
--
-- Source: with a hold, the site says which frame brought the buyer:
--   'nearby'    "Claim a spot nearby" on that frame's card;
--   'community' "Join this community" (the frame is the community's head).
-- It is kept for every frame bought that way, gifts too, so that later
-- features (bloodlines, a tag for bringing people) have the whole history.
--
-- Communities grow round one frame, the head. A frame joins the head's group
-- when it was bought from the head or from one of its members (nearby or
-- join) and its cell touches the group by a side or a corner: a group is one
-- patch, and groups never nest. Gifts never join: that would tie the giver to
-- the recipient in public. A member stays in its group for good and is never
-- a head itself. Once a group has more than 8 members (the ninth is past the
-- 3x3 square round the head), the head's owner may name it: a row in
-- communities. Only named groups show on the wall.
alter table frames
  add column source         text constraint frames_source check (source in ('nearby', 'community')),
  add column source_frame   bigint references frames (id),
  add column community_root bigint references frames (id),
  add constraint frames_source_frame check ((source is null) = (source_frame is null)),
  add constraint frames_community_root check (community_root <> id);

create index frames_community_root on frames (community_root) where community_root is not null;
create index frames_source_frame on frames (source_frame) where source_frame is not null;

create table communities (
  id          bigserial primary key,
  head_frame  bigint not null unique references frames (id),
  name        text not null constraint communities_name check (char_length(name) between 1 and 40),
  description text not null default '' constraint communities_description check (char_length(description) <= 280),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
-- Two communities never share a name, whatever the case.
create unique index communities_name_key on communities (lower(name));

-- The group a frame at (x, y) bought from p_source joins: the source's group
-- (its head, or the source itself when it heads one or stands alone), if the
-- cell touches a live frame of that group. Null otherwise.
create function group_for(p_source bigint, p_x int, p_y int) returns bigint language sql stable as $$
  with root as (
    select coalesce(f.community_root, f.id) as id
    from frames f
    where f.id = p_source and f.status = 'active' and f.zone <> 0
  )
  select r.id from root r
  where exists (
    select 1 from cells c join frames m on m.id = c.frame_id
    where c.x between p_x - 1 and p_x + 1 and c.y between p_y - 1 and p_y + 1
      and m.status = 'active' and (m.id = r.id or m.community_root = r.id)
  )
$$;

-- Same as in 010, plus where the buyer came from. A source that is not a
-- live frame is dropped. The group is settled here, at the hold: frames never
-- move, so a frame that touches the group now touches it for good.
drop function reserve_frame(int, int, int, int, int, text, text, text, text, int, bigint, text);
create function reserve_frame(
  p_x int, p_y int, p_size int, p_zone int, p_price int,
  p_name text, p_note text, p_photo text, p_holder text, p_minutes int,
  p_owner bigint default null, p_gift_token text default null,
  p_source text default null, p_source_frame bigint default null
) returns bigint language plpgsql as $$
declare
  fid bigint;
  c text;
  gift boolean := p_gift_token is not null;
  src bigint;
  grp bigint;
begin
  perform expire_reservations();
  if p_source is not null and p_source_frame is not null then
    select id into src from frames where id = p_source_frame and status = 'active';
  end if;
  if src is not null and not gift then
    grp := group_for(src, p_x, p_y);
  end if;
  begin
    insert into frames (x, y, size, zone, price_cents, name, note, photo_key, status, holder, expires_at,
                        owner_id, gifted_by, gift_state, gift_token, source, source_frame, community_root)
    values (p_x, p_y, p_size, p_zone, p_price,
            case when gift then '' else p_name end,
            case when gift then '' else coalesce(p_note, '') end,
            case when gift then null else p_photo end,
            'reserved', p_holder, now() + make_interval(mins => p_minutes),
            case when gift then null else p_owner end,
            case when gift then p_owner end,
            case when gift then 'wrapped' end,
            p_gift_token,
            case when src is not null then p_source end,
            src,
            grp)
    returning id into fid;

    insert into cells (x, y, frame_id)
    select p_x + i, p_y + j, fid
    from generate_series(0, p_size - 1) i, generate_series(0, p_size - 1) j;
  exception when unique_violation then
    get stacked diagnostics c = constraint_name;
    if c = 'cells_pkey' then
      raise exception 'spot_taken' using errcode = 'P0001';
    elsif c = 'frames_one_hold_per_holder' then
      raise exception 'hold_exists' using errcode = 'P0001';
    end if;
    raise;
  end;
  return fid;
end $$;

-- How many live members a head's group has, the head not counted.
create function group_size(p_head bigint) returns int language sql stable as $$
  select count(*)::int from frames where community_root = p_head and status = 'active'
$$;
