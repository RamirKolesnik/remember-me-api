-- The heart becomes an anatomical heart drawn in cells: 25 cells wide, 35
-- tall, one pixel per cell, its box at (488, 483). Around the drawing, one
-- ring of glow that is never on sale, so the heart always stands clear of the
-- photos. The drawing is HEART_ART in src/domain/wall.ts, row for row; the
-- glow is every cell that touches it, corners included. A test checks that
-- this and wall.ts agree on every cell.
--
-- The heart stays one frame (zone 0) at its box's corner, its size the box's
-- longer side (35); its cells are only those of the drawing.
--
-- Frames already on cells the drawing or its glow now take (test frames
-- before launch) move to the nearest free cell of the same zone, keeping
-- their number, price and everything else; their story cards are dropped so
-- they are drawn again with the new cell.

create function heart_art() returns text[] language sql immutable parallel safe as $$
  select array[
    '............ooo..........',
    '.........2ooo2oooo.......',
    '........4o2o2o3o2oo......',
    '....ooooo2o2o3ooo2o......',
    '...oo222oo3oo3o22o4......',
    '..oo2ooo2o322332o2oo.....',
    '..o2o4112o3444333o2o.....',
    '..o2o432o343222333o2ooo..',
    '..o2o422o432222233ooo2oo.',
    '..o2o42o24222oooooo44o2o.',
    '..o2o32o3222oo3344442o2o.',
    '..o2o22o3222o23443222o2o.',
    '..o2o22o3222o23221ooo2oo.',
    '.o3o2222122o2332oo2o2oo..',
    '.o3o242212o1333o1223o2o..',
    'o2o232221222233o22222o2o.',
    'o3o222221333311ooo222o2o.',
    'o3o22221234433322ooooo2o.',
    'o2o221122443344223333o2oo',
    'o2o1113243333444234432o2o',
    'o2o1233233333344233442o2o',
    'o2o1233323333332223342o2o',
    'o2o1233332333322322332o2o',
    'oo3o223332333323322232o2o',
    '.o3o222333133323323231o2o',
    '.oo2o22233333333323321o2o',
    '..o2o12223333333223321o2o',
    '..oo2o222233333223332o2oo',
    '...oo1o22222333223322o2o.',
    '....oo2o222222222322o2oo.',
    '.....oo2oo2222222222o2o..',
    '......oo22ooo2222222o2o..',
    '.......ooo222ooooooo2oo..',
    '.........oooo2222222oo...',
    '............ooooooooo....'
  ]
$$;

create function is_heart_cell(p_x int, p_y int) returns boolean language sql immutable parallel safe as $$
  select p_x between 488 and 512 and p_y between 483 and 517
     and substr((heart_art())[p_y - 482], p_x - 487, 1) <> '.'
$$;

-- 0: not the heart, 1: the drawing, 2: its glow.
create function heart_area(p_x int, p_y int) returns smallint language sql immutable parallel safe as $$
  select (case
    when is_heart_cell(p_x, p_y) then 1
    when exists (
      select 1 from generate_series(-1, 1) dx, generate_series(-1, 1) dy where is_heart_cell(p_x + dx, p_y + dy)
    ) then 2
    else 0
  end)::smallint
$$;

create function heart_cells() returns table (x int, y int) language sql immutable parallel safe as $$
  select 488 + i, 483 + j from generate_series(0, 24) i, generate_series(0, 34) j where is_heart_cell(488 + i, 483 + j)
$$;

alter table frames
  drop constraint frames_size,
  drop constraint frames_heart,
  drop constraint frames_off_heart;

-- Move frames off the drawing and its glow: nearest free cell first, in the
-- same zone, never onto the heart.
do $$
declare
  f record;
  nx int;
  ny int;
begin
  for f in
    select id, x, y, zone from frames where zone <> 0 and heart_area(x, y) > 0 order by number nulls last, id
  loop
    nx := null;
    for r in 1..60 loop
      select c.x, c.y into nx, ny
      from (
        select f.x + dx as x, f.y + dy as y
        from generate_series(-r, r) dx, generate_series(-r, r) dy
        where greatest(abs(dx), abs(dy)) = r
      ) c
      where c.x between 0 and 1001 and c.y between 0 and 1001
        and heart_area(c.x, c.y) = 0
        and (case
          when c.x between 451 and 550 and c.y between 451 and 550 then 1
          when c.x between 351 and 650 and c.y between 351 and 650 then 2
          when c.x between 201 and 800 and c.y between 201 and 800 then 3
          else 4
        end) = f.zone
        and not exists (select 1 from cells k where k.x = c.x and k.y = c.y)
      order by abs(c.x - f.x) + abs(c.y - f.y), c.y, c.x
      limit 1;
      exit when nx is not null;
    end loop;
    if nx is null then
      raise exception 'no free cell for frame %', f.id;
    end if;
    update cells set x = nx, y = ny where frame_id = f.id;
    update frames set x = nx, y = ny where id = f.id;
    delete from frame_stories where frame_id = f.id;
  end loop;
end $$;

-- A heart placed before this keeps its owner: it takes the drawing's cells.
do $$
declare h bigint;
begin
  select id into h from frames where zone = 0;
  if h is not null then
    delete from cells where frame_id = h;
    update frames set x = 488, y = 483, size = 35 where id = h;
    insert into cells (x, y, frame_id) select c.x, c.y, h from heart_cells() c;
    delete from frame_stories where frame_id = h;
  end if;
end $$;

alter table frames
  add constraint frames_size check (size = 1 or (zone = 0 and size = 35)),
  -- Zone 0 is the heart and nothing else.
  add constraint frames_heart check ((zone = 0) = (x = 488 and y = 483 and size = 35)),
  -- Ordinary frames (all 1x1) never take the drawing or its glow.
  add constraint frames_off_heart check (zone = 0 or heart_area(x, y) = 0);

-- Same as in 007, for the drawn heart. p_price is in whole dollars, as
-- written in the deal (from 10000), and is stored in cents.
--   select place_heart('Name', 'Note', '<photo key>', 10000, 'deal-001');
create or replace function place_heart(p_name text, p_note text, p_photo text, p_price int, p_deal_ref text)
returns bigint language plpgsql as $$
declare fid bigint;
begin
  begin
    insert into frames (x, y, size, zone, price_cents, name, note, photo_key, status, payment_ref, paid_at)
    values (488, 483, 35, 0, p_price::bigint * 100, p_name, coalesce(p_note, ''), p_photo, 'active', p_deal_ref, now())
    returning id into fid;

    insert into cells (x, y, frame_id) select c.x, c.y, fid from heart_cells() c;
  exception when unique_violation then
    raise exception 'heart_sold' using errcode = 'P0001';
  end;
  return fid;
end $$;
