-- Profiles make themselves (owner's decision, 25.12.2026).
--
-- An owner key gets its profile the moment its first frame goes live: bought
-- for itself, or a gift it unwrapped. Every frame of the key is on it, always
-- public: no hiding frames, no taking the profile down (the decision of
-- 07.12, "a profile only if you want one", is dropped). The handle starts as
-- hb<number of that first frame> ("heartbeat"), the name and the picture are
-- the first frame's; the owner can change them all. A key that only gave
-- gifts has no profile until a frame of its own goes live.

-- Every frame is on the profile now.
alter table profiles drop column hidden;

-- Its own picture, uploaded like a frame's photo (and moderated the same way).
-- When set it wins over photo_frame.
alter table profiles add column photo_key text references photos (id) on delete set null;

-- The profile of an owner key, made from one of its frames if it has none yet.
-- Never raises: a frame going live must not fail because of its profile.
create function ensure_profile(p_owner bigint, p_frame bigint) returns void language plpgsql as $$
declare
  f record;
  base text;
  h text;
  n int := 1;
begin
  if exists (select 1 from profiles where owner_id = p_owner) then
    return;
  end if;
  select number, name, photo_key into f from frames where id = p_frame;
  if not found then
    return;
  end if;
  base := 'hb' || coalesce(f.number, p_frame)::text;
  h := base;
  loop
    begin
      insert into profiles (owner_id, handle, name, photo_frame)
      values (p_owner, h,
              coalesce(nullif(btrim(f.name), ''), 'Heartbeat #' || coalesce(f.number, p_frame)::text),
              case when f.photo_key is not null then p_frame end)
      on conflict (owner_id) do nothing;
      return;
    exception
      -- Someone already has that handle (they typed it in): try hb212_2, hb212_3...
      when unique_violation then
        n := n + 1;
        if n > 50 then
          return;
        end if;
        h := base || '_' || n::text;
      when check_violation then
        raise warning 'ensure_profile(%, %): %', p_owner, p_frame, sqlerrm;
        return;
    end;
  end loop;
end $$;

create function frames_profile() returns trigger language plpgsql as $$
begin
  perform ensure_profile(new.owner_id, new.id);
  return null;
end $$;

-- A frame of the key goes live (paid), or a gift becomes the key's (unwrapped).
create trigger frames_profile after insert or update of status, owner_id on frames
  for each row when (new.status = 'active' and new.owner_id is not null)
  execute function frames_profile();

-- Keys that already have frames get their profile now, from their first frame.
select ensure_profile(o.owner_id, o.id)
from (
  select distinct on (owner_id) owner_id, id
  from frames
  where status = 'active' and owner_id is not null
  order by owner_id, coalesce(unwrapped_at, paid_at) nulls last, number nulls last, id
) o
where not exists (select 1 from profiles p where p.owner_id = o.owner_id);
