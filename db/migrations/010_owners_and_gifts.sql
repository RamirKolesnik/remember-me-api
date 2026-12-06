-- Owner keys and gifts.
--
-- Owner keys: there are no accounts. The site makes a random UUID per visitor,
-- keeps it in the browser and sends it with purchases. Only its SHA-256 is
-- stored. Frames bought with a key belong to it ("My frames", "My gifts").
--
-- Gifts: the giver picks and pays for a spot; the frame goes live wrapped
-- (a gift box on the wall, with its number but no name or photo). Whoever has
-- the gift link unwraps it once: name, note and photo, and the country of
-- their IP. The frame then belongs to the recipient's key.
create table owners (
  id         bigserial primary key,
  key_hash   bytea not null unique check (octet_length(key_hash) = 32),
  created_at timestamptz not null default now()
);

alter table frames
  add column owner_id     bigint references owners (id),
  add column gifted_by    bigint references owners (id),
  add column gift_state   text constraint frames_gift_state check (gift_state in ('wrapped', 'unwrapped')),
  add column gift_token   text unique constraint frames_gift_token check (gift_token ~ '^[A-Za-z0-9_-]{32,64}$'),
  add column unwrapped_at timestamptz,
  -- A gift always has its link, and only gifts have one.
  add constraint frames_gift check ((gift_state is null) = (gift_token is null));

-- A wrapped gift has no name yet; every other frame has one.
alter table frames drop constraint frames_name_check;
alter table frames add constraint frames_name check (
  char_length(name) <= 40 and (char_length(name) >= 1 or coalesce(gift_state = 'wrapped', false))
);

create index frames_owner on frames (owner_id) where owner_id is not null;
create index frames_gifted_by on frames (gifted_by) where gifted_by is not null;

-- The owner with this key hash, made on first use.
create function owner_of(p_hash bytea) returns bigint language plpgsql as $$
declare v bigint;
begin
  insert into owners (key_hash) values (p_hash) on conflict (key_hash) do nothing returning id into v;
  if v is null then
    select id into v from owners where key_hash = p_hash;
  end if;
  return v;
end $$;

-- Same as in 005, plus the owner and, for a gift, the giver and the gift link.
-- A gift is held with an empty name; it is wrapped until someone unwraps it.
drop function reserve_frame(int, int, int, int, int, text, text, text, text, int);
create function reserve_frame(
  p_x int, p_y int, p_size int, p_zone int, p_price int,
  p_name text, p_note text, p_photo text, p_holder text, p_minutes int,
  p_owner bigint default null, p_gift_token text default null
) returns bigint language plpgsql as $$
declare
  fid bigint;
  c text;
  gift boolean := p_gift_token is not null;
begin
  perform expire_reservations();
  begin
    insert into frames (x, y, size, zone, price_cents, name, note, photo_key, status, holder, expires_at,
                        owner_id, gifted_by, gift_state, gift_token)
    values (p_x, p_y, p_size, p_zone, p_price,
            case when gift then '' else p_name end,
            case when gift then '' else coalesce(p_note, '') end,
            case when gift then null else p_photo end,
            'reserved', p_holder, now() + make_interval(mins => p_minutes),
            case when gift then null else p_owner end,
            case when gift then p_owner end,
            case when gift then 'wrapped' end,
            p_gift_token)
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

-- Unwrap a paid gift, once. Raises 'gift_not_found' or 'gift_unwrapped' (P0001).
create function unwrap_gift(
  p_token text, p_name text, p_note text, p_photo text, p_owner bigint, p_country text
) returns bigint language plpgsql as $$
declare fid bigint;
begin
  update frames
  set name = p_name, note = coalesce(p_note, ''), photo_key = p_photo, owner_id = p_owner,
      country = p_country, gift_state = 'unwrapped', unwrapped_at = now()
  where gift_token = p_token and gift_state = 'wrapped' and status = 'active'
  returning id into fid;
  if fid is null then
    if exists (select 1 from frames where gift_token = p_token and gift_state = 'unwrapped') then
      raise exception 'gift_unwrapped' using errcode = 'P0001';
    end if;
    raise exception 'gift_not_found' using errcode = 'P0001';
  end if;
  return fid;
end $$;
