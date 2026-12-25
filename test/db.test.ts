// Database tests: run against a real PostgreSQL through the psql CLI.
// Set TEST_DATABASE_URL to a server you can create databases on, e.g.
//   TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres npm test
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { wallNow, type Queryable } from '../src/milestones.ts'
import { HEART, HEART_CELLS, isHeartCell, isHeartGlow, milestonesOf, WAVE_UNLOCK_SHARE, ZONES } from '../src/domain/wall.ts'

const admin = process.env.TEST_DATABASE_URL
const skip = admin ? false : 'TEST_DATABASE_URL is not set'
const dbName = `rm_test_${process.pid}`
let url = ''

function psql(target: string, args: string[]): string {
  return execFileSync('psql', [target, '-tAX', '-v', 'ON_ERROR_STOP=1', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  }).trim()
}
const sql = (q: string) => psql(url, ['-c', q])

function sqlError(q: string): string {
  try {
    sql(q)
  } catch (e) {
    return String((e as { stderr?: string }).stderr ?? e)
  }
  return ''
}

const reserve = (x: number, y: number, holder: string, minutes = 15) =>
  `select reserve_frame(${x}, ${y}, 1, 1, 9900, 'Test', 'hi', null, '${holder}', ${minutes})`

before(() => {
  if (!admin) return
  psql(admin, ['-c', `create database ${dbName}`])
  const u = new URL(admin)
  u.pathname = `/${dbName}`
  url = u.toString()
  const dir = join(import.meta.dirname, '..', 'db', 'migrations')
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    psql(url, ['-f', join(dir, f)])
  }
})

after(() => {
  if (admin) psql(admin, ['-c', `drop database if exists ${dbName} with (force)`])
})

test('a hold takes its cell, priced in cents', { skip }, () => {
  const id = sql(reserve(520, 496, 'a'))
  assert.match(id, /^\d+$/)
  assert.equal(sql(`select count(*) from cells where frame_id = ${id}`), '1')
  assert.equal(sql(`select price_cents from frames where id = ${id}`), '9900')
})

test('a taken cell is refused', { skip }, () => {
  assert.match(sqlError(reserve(520, 496, 'b')), /spot_taken/)
  assert.equal(sql(`select count(*) from frames where holder = 'b'`), '0')
})

test('frames on sale are 1x1 only', { skip }, () => {
  assert.match(sqlError(`select reserve_frame(30, 30, 2, 4, 499, 'Big', '', null, 'big', 15)`), /frames_size/)
})

test('one live hold per client', { skip }, () => {
  assert.match(sqlError(reserve(10, 10, 'a')), /hold_exists/)
})

test('the database and wall.ts agree on the heart and its glow, cell for cell', { skip }, () => {
  const got = sql(`select string_agg(heart_area(x, y)::text, '' order by y, x)
    from generate_series(${HEART.x - 3}, ${HEART.x + HEART.w + 2}) x, generate_series(${HEART.y - 3}, ${HEART.y + HEART.h + 2}) y`)
  let want = ''
  for (let y = HEART.y - 3; y <= HEART.y + HEART.h + 2; y++) {
    for (let x = HEART.x - 3; x <= HEART.x + HEART.w + 2; x++) want += isHeartCell(x, y) ? '1' : isHeartGlow(x, y) ? '2' : '0'
  }
  assert.equal(got, want)
  assert.equal(sql('select count(*) from heart_cells()'), String(HEART_CELLS))
})

test('no hold can touch the heart or its glow', { skip }, () => {
  assert.match(sqlError(reserve(500, 500, 'c')), /frames_off_heart/)
  assert.match(sqlError(reserve(495, 506, 'c')), /frames_off_heart/)
  assert.match(sqlError(reserve(487, 500, 'c')), /frames_off_heart/, 'glow')
  assert.match(sql(reserve(486, 500, 'c')), /^\d+$/)
})

test('the heart is placed once, by hand', { skip }, () => {
  assert.match(sql(`select place_heart('Owner', 'hi', null, 12000, 'deal-1')`), /^\d+$/)
  assert.equal(sql(`select count(*) from cells c join frames f on f.id = c.frame_id where f.zone = 0`), String(HEART_CELLS))
  assert.equal(sql(`select count(*) from cells c join frames f on f.id = c.frame_id where f.zone = 0 and heart_area(c.x, c.y) <> 1`), '0')
  assert.equal(sql(`select x || ',' || y || ',' || size from frames where zone = 0`), `${HEART.x},${HEART.y},${HEART.size}`)
  assert.equal(sql(`select number is not null from frames where zone = 0`), 't')
  assert.equal(sql(`select price_cents from frames where zone = 0`), '1200000', 'dollars in, cents stored')
  assert.match(sqlError(`select place_heart('Other', '', null, 10000, 'deal-2')`), /heart_sold/)
  // Zone 0 is only ever the drawn heart.
  assert.match(sqlError(`insert into frames (x, y, size, zone, price_cents, name, status) values (10, 10, 1, 0, 1, 'x', 'active')`), /frames_heart/)
})

test('payment turns a hold into a frame, once', { skip }, () => {
  const id = sql(`select id from frames where holder = 'a'`)
  assert.equal(sql(`select activate_frame(${id}, 'pay_1')`), 't')
  assert.equal(sql(`select status from frames where id = ${id}`), 'active')
  assert.equal(sql(`select activate_frame(${id}, 'pay_1b')`), 'f')
  // The client can hold a new spot once the first one is paid.
  assert.match(sql(reserve(10, 10, 'a')), /^\d+$/)
})

test('expired holds free their cells', { skip }, () => {
  sql(reserve(100, 100, 'd', -10))
  assert.equal(sql('select expire_reservations()'), '1')
  assert.equal(sql('select count(*) from cells where x = 100 and y = 100'), '0')
  assert.match(sql(reserve(100, 100, 'e')), /^\d+$/)
})

test('a released hold frees its cells at once', { skip }, () => {
  const id = sql(reserve(300, 300, 'g'))
  assert.equal(sql(`select release_hold(${id})`), 't')
  assert.equal(sql(`select count(*) from cells where frame_id = ${id}`), '0')
  assert.equal(sql(`select release_hold(${id})`), 'f')
  assert.match(sql(reserve(300, 300, 'g')), /^\d+$/)
})

test('a late payment for an expired hold is not activated', { skip }, () => {
  const id = sql(reserve(200, 200, 'f', -10))
  sql('select expire_reservations()')
  assert.equal(sql(`select activate_frame(${id}, 'pay_late')`), 'f')
})

test('frames get numbers in the order they go live', { skip }, () => {
  const a = sql(reserve(600, 600, 'n1'))
  const b = sql(reserve(602, 600, 'n2'))
  assert.equal(sql(`select number from frames where id = ${a}`), '', 'a hold has no number')
  sql(`select activate_frame(${b}, 'pay_n2')`)
  sql(`select activate_frame(${a}, 'pay_n1')`)
  const nb = Number(sql(`select number from frames where id = ${b}`))
  const na = Number(sql(`select number from frames where id = ${a}`))
  assert.ok(nb > 0)
  assert.equal(na, nb + 1)
  // Hiding and showing a frame keeps its number.
  sql(`update frames set status = 'hidden' where id = ${a}`)
  sql(`update frames set status = 'active' where id = ${a}`)
  assert.equal(Number(sql(`select number from frames where id = ${a}`)), na)
})

// psql prints the command tag after the returned row: keep the first line only.
const insertActive = (x: number, y: number, name: string) => sql(
  `insert into frames (x, y, size, zone, price_cents, name, status, paid_at)
   values (${x}, ${y}, 1, 3, 999, '${name}', 'active', now()) returning id`,
).split('\n')[0]!

test('frames inserted as active get numbers too', { skip }, () => {
  const id = insertActive(700, 700, 'Seed')
  assert.match(sql(`select number from frames where id = ${id}`), /^\d+$/)
  assert.equal(sql(`select count(*) from frames where status = 'active' and number is null`), '0')
  assert.equal(sql(`select count(*) - count(distinct number) from frames where number is not null`), '0')
})

test('a story card goes away with its frame', { skip }, () => {
  const id = insertActive(710, 710, 'Gone')
  sql(`insert into frame_stories (frame_id, mime, data) values (${id}, 'image/jpeg', '\\xffd8ff')`)
  sql(`delete from frames where id = ${id}`)
  assert.equal(sql(`select count(*) from frame_stories where frame_id = ${id}`), '0')
})

const key = (c: string) => `'\\x${c.repeat(64)}'::bytea`

test('an owner key is stored once, by its hash', { skip }, () => {
  const a = sql(`select owner_of(${key('a')})`)
  assert.equal(sql(`select owner_of(${key('a')})`), a)
  assert.notEqual(sql(`select owner_of(${key('b')})`), a)
  assert.match(sqlError(`select owner_of('\\x00'::bytea)`), /check/)
})

const token = (c: string) => c.repeat(32)

test('a frame bought with a key belongs to it', { skip }, () => {
  const owner = sql(`select owner_of(${key('a')})`)
  const id = sql(`select reserve_frame(640, 640, 1, 2, 299, 'Mine', '', null, 'o1', 15, ${owner})`)
  assert.equal(sql(`select owner_id = ${owner} and gifted_by is null and gift_state is null from frames where id = ${id}`), 't')
})

test('a gift is held wrapped, gets its number when paid and unwraps once', { skip }, () => {
  const giver = sql(`select owner_of(${key('c')})`)
  const getter = sql(`select owner_of(${key('d')})`)
  // Whatever name came with it, a gift is held nameless.
  const id = sql(`select reserve_frame(642, 640, 1, 2, 299, 'Ignored', 'x', null, 'g1', 15, ${giver}, '${token('g')}')`)
  assert.equal(sql(`select name = '' and owner_id is null and gifted_by = ${giver}, gift_state from frames where id = ${id}`), 't|wrapped')
  // Not paid yet: nothing to unwrap.
  assert.match(sqlError(`select unwrap_gift('${token('g')}', 'Ann', 'hi', null, ${getter}, 'DE')`), /gift_not_found/)
  sql(`select activate_frame(${id}, 'pay_gift')`)
  assert.match(sql(`select number from frames where id = ${id}`), /^\d+$/, 'the number comes with the payment')
  assert.equal(sql(`select unwrap_gift('${token('g')}', 'Ann', 'hi', null, ${getter}, 'DE')`), id)
  assert.equal(sql(`select name, owner_id = ${getter}, gifted_by = ${giver}, country, gift_state from frames where id = ${id}`), `Ann|t|t|DE|unwrapped`)
  assert.match(sqlError(`select unwrap_gift('${token('g')}', 'Bob', '', null, null, null)`), /gift_unwrapped/)
  assert.match(sqlError(`select unwrap_gift('${token('z')}', 'Bob', '', null, null, null)`), /gift_not_found/)
})

// A frame bought from another one ("Claim a spot nearby" / "Join this community"), held and paid.
let holds = 0
const buy = (x: number, y: number, source: number | string | null, opts: { gift?: boolean; pay?: boolean } = {}) => {
  const src = source === null ? 'null, null' : `'nearby', ${source}`
  const gift = opts.gift ? `'${String(++holds).padStart(32, 'q')}'` : 'null'
  const id = sql(`select reserve_frame(${x}, ${y}, 1, 3, 199, 'N', '', null, 'src${++holds}', 15, null, ${gift}, ${src})`)
  if (opts.pay !== false) sql(`select activate_frame(${id}, 'pay_src_${id}')`)
  return id
}
const rootOf = (id: string) => sql(`select coalesce(community_root::text, '-') from frames where id = ${id}`)

test('a frame bought next to another joins its group when it touches it', { skip }, () => {
  const head = buy(700, 700, null)
  const a = buy(701, 700, head)
  assert.equal(rootOf(a), head, 'next to the head: in')
  assert.equal(sql(`select source, source_frame from frames where id = ${a}`), `nearby|${head}`)
  // From a member, touching that member by a corner only: in, and in the head's group (no nesting).
  const b = buy(702, 701, a)
  assert.equal(rootOf(b), head)
  // From a member, but not touching the group: the source is kept, the group is not joined.
  const far = buy(705, 700, a)
  assert.equal(rootOf(far), '-')
  assert.equal(sql(`select source_frame from frames where id = ${far}`), a)
  assert.equal(sql(`select group_size(${head})`), '2')
  // A frame that stands alone heads its own group.
  const c = buy(706, 700, far)
  assert.equal(rootOf(c), far)
})

test('gifts, unpaid holds and unknown sources never grow a group', { skip }, () => {
  const head = buy(720, 720, null)
  const gift = buy(721, 720, head, { gift: true })
  assert.equal(rootOf(gift), '-', 'a gift never joins')
  assert.equal(sql(`select source, source_frame from frames where id = ${gift}`), `nearby|${head}`)
  const held = buy(720, 721, head, { pay: false })
  assert.equal(rootOf(held), head, 'a hold joins, but counts only once paid')
  assert.equal(sql(`select group_size(${head})`), '0')
  // A hold is no source yet, and touching only a hold is not touching the group.
  const past = buy(720, 722, held)
  assert.equal(sql(`select coalesce(source_frame::text, '-') from frames where id = ${past}`), '-')
  assert.equal(rootOf(past), '-')
  const beside = buy(721, 722, head)
  assert.equal(rootOf(beside), '-', 'touches the hold only, not a live frame of the group')
  const ghost = buy(730, 730, 999999)
  assert.equal(sql(`select coalesce(source, '-'), coalesce(source_frame::text, '-'), coalesce(community_root::text, '-') from frames where id = ${ghost}`), '-|-|-')
  sql(`select activate_frame(${held}, 'pay_held')`)
  assert.equal(sql(`select group_size(${head})`), '1')
})

test('a community has one head and a name no other has, whatever the case', { skip }, () => {
  const h1 = buy(740, 740, null)
  const h2 = buy(750, 750, null)
  sql(`insert into communities (head_frame, name) values (${h1}, 'Night Owls')`)
  assert.match(sqlError(`insert into communities (head_frame, name) values (${h2}, 'night owls')`), /communities_name_key/)
  assert.match(sqlError(`insert into communities (head_frame, name) values (${h1}, 'Early Birds')`), /communities_head_frame_key/)
  assert.match(sqlError(`insert into communities (head_frame, name) values (${h2}, '')`), /communities_name/)
})

const communityOf = (id: string) => sql(`select coalesce(community::text, '-') from frames where id = ${id}`)

test('a frame carries its community: the head, every member, and those who join later', { skip }, () => {
  const head = buy(760, 760, null)
  const a = buy(761, 760, head)
  const held = buy(760, 761, head, { pay: false })
  const gift = buy(759, 760, head, { gift: true })
  assert.equal(communityOf(head), '-', 'no community before it is named')
  assert.equal(communityOf(a), '-')
  const c = sql(`with n as (insert into communities (head_frame, name) values (${head}, 'Lanterns') returning id) select id from n`)
  assert.equal(communityOf(head), c, 'the head')
  assert.equal(communityOf(a), c, 'a member')
  assert.equal(communityOf(held), c, 'a member still on hold')
  assert.equal(communityOf(gift), '-', 'a gift never joins')
  const b = buy(762, 761, a)
  assert.equal(communityOf(b), c, 'joins after the naming')
  const far = buy(770, 760, head)
  assert.equal(communityOf(far), '-', 'bought from the head but not touching the group')
  // Renaming keeps the same community.
  sql(`update communities set name = 'Lights' where id = ${c}`)
  assert.equal(communityOf(b), c)
  // Nobody may set it by hand on a hold.
  const forged = sql(`with n as (insert into frames (x, y, size, zone, price_cents, name, status, holder, expires_at, community)
    values (780, 780, 1, 3, 199, 'F', 'reserved', 'forge', now() + interval '1 minute', ${c}) returning id) select id from n`)
  assert.equal(communityOf(forged), '-')
})

test('frames.community matches the community of the group for every frame', { skip }, () => {
  assert.equal(sql(`select count(*) from frames f where community is distinct from
    (select c.id from communities c where c.head_frame = coalesce(f.community_root, f.id))`), '0')
})

test('only a wrapped gift may have no name', { skip }, () => {
  assert.match(sqlError(`select reserve_frame(644, 640, 1, 2, 299, '', '', null, 'n0', 15)`), /frames_name/)
  assert.match(sqlError(`update frames set gift_state = null where gift_token is not null`), /frames_gift/)
})

test('an owner has at most one profile, and a handle one owner', { skip }, () => {
  const a = sql(`select owner_of(${key('e')})`)
  const b = sql(`select owner_of(${key('f')})`)
  sql(`insert into profiles (owner_id, handle, name) values (${a}, 'aziza', 'Aziza')`)
  assert.match(sqlError(`insert into profiles (owner_id, handle, name) values (${a}, 'other', 'Again')`), /profiles_pkey/)
  assert.match(sqlError(`insert into profiles (owner_id, handle, name) values (${b}, 'aziza', 'Copy')`), /profiles_handle_key/)
  assert.match(sqlError(`insert into profiles (owner_id, handle, name) values (${b}, 'Aziza', 'Caps')`), /profiles_handle/)
  assert.match(sqlError(`insert into profiles (owner_id, handle, name) values (${b}, 'bee', '')`), /profiles_name/)
  assert.match(sqlError(`insert into profiles (owner_id, handle, name, bio) values (${b}, 'bee', 'B', '${'x'.repeat(161)}')`), /profiles_bio/)
  // Its picture's frame may go; the profile stays.
  const f = sql(`select reserve_frame(646, 640, 1, 2, 299, 'Face', '', null, 'pf', 15, ${a})`)
  sql(`update profiles set photo_frame = ${f} where owner_id = ${a}`)
  sql(`delete from frames where id = ${f}`)
  assert.equal(sql(`select photo_frame is null from profiles where owner_id = ${a}`), 't')
})

test('a key gets its profile when its first frame goes live', { skip }, () => {
  const o = sql(`select owner_of(${key('1')})`)
  // A hold is not a frame yet.
  const f = sql(`select reserve_frame(650, 640, 1, 2, 299, 'Grandma Ann', '', null, 'ap1', 15, ${o})`)
  assert.equal(sql(`select count(*) from profiles where owner_id = ${o}`), '0')
  sql(`select activate_frame(${f}, 'pay-ap1')`)
  const n = sql(`select number from frames where id = ${f}`)
  assert.equal(sql(`select handle || '|' || name || '|' || bio || '|' || coalesce(photo_frame::text, '-') from profiles where owner_id = ${o}`), `hb${n}|Grandma Ann||-`)
  // The next frame changes nothing.
  const g = sql(`select reserve_frame(651, 640, 1, 2, 299, 'Second', '', null, 'ap2', 15, ${o})`)
  sql(`select activate_frame(${g}, 'pay-ap2')`)
  assert.equal(sql(`select handle || '|' || name from profiles where owner_id = ${o}`), `hb${n}|Grandma Ann`)
  // A gift makes none for its giver: the frame isn't theirs.
  const giver = sql(`select owner_of(${key('2')})`)
  const w = sql(`select reserve_frame(652, 640, 1, 2, 299, '', '', null, 'ap3', 15, ${giver}, '${'t'.repeat(32)}')`)
  sql(`select activate_frame(${w}, 'pay-ap3')`)
  assert.equal(sql(`select count(*) from profiles where owner_id = ${giver}`), '0')
  // Unwrapped, it makes the recipient's, with the name and the photo it was opened with.
  sql(`insert into photos (id, mime, data) values ('ProfilePhoto1', 'image/png', '\\x00')`)
  const r = sql(`select owner_of(${key('3')})`)
  sql(`select unwrap_gift('${'t'.repeat(32)}', 'Rustam', '', 'ProfilePhoto1', ${r}, null)`)
  const m = sql(`select number from frames where id = ${w}`)
  assert.equal(sql(`select handle || '|' || name || '|' || photo_frame from profiles where owner_id = ${r}`), `hb${m}|Rustam|${w}`)
})

test('a handle someone typed in first: the made one gets _2', { skip }, () => {
  const a = sql(`select owner_of(${key('4')})`)
  const b = sql(`select owner_of(${key('5')})`)
  const f = sql(`select reserve_frame(653, 640, 1, 2, 299, 'Bee', '', null, 'tk1', 15)`)
  sql(`select activate_frame(${f}, 'pay-tk1')`)
  const n = sql(`select number from frames where id = ${f}`)
  sql(`insert into profiles (owner_id, handle, name) values (${a}, 'hb${n}', 'Typed it')`)
  sql(`update frames set owner_id = ${b} where id = ${f}`)
  assert.equal(sql(`select handle from profiles where owner_id = ${b}`), `hb${n}_2`)
  assert.equal(sql(`select handle from profiles where owner_id = ${a}`), `hb${n}`)
})

test('017: keys that already had frames get their profiles, hidden frames go', { skip }, () => {
  const name = `${dbName}_profiles`
  psql(admin!, ['-c', `create database ${name}`])
  const u = new URL(admin!)
  u.pathname = `/${name}`
  const db = u.toString()
  const q = (s: string) => psql(db, ['-c', s])
  try {
    const dir = join(import.meta.dirname, '..', 'db', 'migrations')
    const files = readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()
    for (const f of files.filter((n) => n < '017')) psql(db, ['-f', join(dir, f)])
    const live = (x: number, holder: string, owner: string, name = 'Old', token = '') => {
      const id = q(`select reserve_frame(${x}, 400, 1, 1, 2900, '${name}', '', null, '${holder}', 15, ${owner}${token ? `, '${token}'` : ''})`)
      q(`select activate_frame(${id}, 'pay-${holder}')`)
      return id
    }
    const [a, b, c, d] = ['6', '7', '8', '9'].map((k) => q(`select owner_of(${key(k)})`))
    // a: two frames, no profile; b: an opt-in profile hiding a frame; c: only gave a gift; d: got that gift.
    const a1 = live(400, 'a1', a!, 'Aziza K.')
    live(401, 'a2', a!)
    const b1 = live(402, 'b1', b!)
    q(`insert into profiles (owner_id, handle, name, hidden) values (${b}, 'bekzod', 'Bekzod', array[${b1}]::bigint[])`)
    live(403, 'c1', c!, '', 'g'.repeat(32))
    q(`select unwrap_gift('${'g'.repeat(32)}', 'Dilnoza', '', null, ${d}, null)`)
    for (const f of files.filter((n) => n >= '017')) psql(db, ['-f', join(dir, f)])

    const handle = (o: string) => q(`select coalesce((select handle || '|' || name from profiles where owner_id = ${o}), '-')`)
    const num = (id: string) => q(`select number from frames where id = ${id}`)
    assert.equal(handle(a!), `hb${num(a1)}|Aziza K.`, 'from the first frame')
    assert.equal(handle(b!), 'bekzod|Bekzod', 'a profile stays as it was')
    assert.equal(handle(c!), '-', 'gifts given make no profile')
    assert.match(handle(d!), /^hb\d+\|Dilnoza$/)
    assert.equal(q(`select count(*) from information_schema.columns where table_name = 'profiles' and column_name = 'hidden'`), '0')
  } finally {
    psql(admin!, ['-c', `drop database if exists ${name} with (force)`])
  }
})

// wallNow() through psql: parameters inlined, rows as JSON.
const viaPsql: Queryable = {
  async query<R>(text: string, values: unknown[] = []) {
    const lit = (v: unknown): string => Array.isArray(v) ? `array[${v.map(lit).join(',')}]` : String(Number(v))
    const q = text.replace(/\$(\d+)/g, (_, i: string) => lit(values[Number(i) - 1]))
    return { rows: JSON.parse(sql(`select coalesce(json_agg(t), '[]') from (${q}) t`)) as R[] }
  },
}

test('frames on the new heart move to the nearest free cell of their zone', { skip }, () => {
  const name = `${dbName}_move`
  psql(admin!, ['-c', `create database ${name}`])
  const u = new URL(admin!)
  u.pathname = `/${name}`
  const db = u.toString()
  const q = (s: string) => psql(db, ['-c', s])
  try {
    const dir = join(import.meta.dirname, '..', 'db', 'migrations')
    const files = readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()
    for (const f of files.filter((n) => n < '013')) psql(db, ['-f', join(dir, f)])
    // Frames bought before the heart was drawn: on its cells, on its glow, right next to it, far away.
    const put = (x: number, y: number, holder: string) => {
      const id = q(`select reserve_frame(${x}, ${y}, 1, 1, 2900, 'Old', '', null, '${holder}', 15)`)
      q(`select activate_frame(${id}, 'pay-${holder}')`)
      return id
    }
    const onHeart = put(490, 490, 'a'), onGlow = put(487, 500, 'b'), next = put(486, 500, 'c'), far = put(400, 400, 'd')
    q(`insert into frame_stories (frame_id, mime, data) values (${onGlow}, 'image/jpeg', '\\x00')`)
    const numbers = q(`select string_agg(number::text, ',' order by id) from frames`)
    for (const f of files.filter((n) => n >= '013')) psql(db, ['-f', join(dir, f)])

    assert.equal(q(`select count(*) from frames where zone <> 0 and heart_area(x, y) > 0`), '0', 'nothing left on the heart')
    assert.equal(q(`select count(*) from frames f join cells c on c.frame_id = f.id where c.x <> f.x or c.y <> f.y`), '0')
    assert.equal(q(`select count(*) from frames where zone = 1`), '4', 'same zone')
    assert.equal(q(`select string_agg(number::text, ',' order by id) from frames`), numbers, 'numbers kept')
    assert.equal(q(`select x || ',' || y from frames where id = ${next}`), '486,500', 'frames clear of the heart stay')
    assert.equal(q(`select x || ',' || y from frames where id = ${far}`), '400,400')
    for (const [id, x0, y0] of [[onHeart, 490, 490], [onGlow, 487, 500]] as const) {
      const [x, y] = q(`select x || ',' || y from frames where id = ${id}`).split(',').map(Number)
      assert.ok(Math.max(Math.abs(x! - x0), Math.abs(y! - y0)) <= 6, `moved close by: ${x},${y}`)
    }
    assert.equal(q(`select count(*) from frame_stories where frame_id = ${onGlow}`), '0', 'its story card is drawn again')
  } finally {
    psql(admin!, ['-c', `drop database if exists ${name} with (force)`])
  }
})

test('milestones from SQL match the rules in wall.ts', { skip }, async () => {
  const z1 = ZONES[0]!, z2 = ZONES[1]!
  const unlockAt = Math.ceil((z1.capacity + z2.capacity) * WAVE_UNLOCK_SHARE)
  // Earlier tests hold frames with made-up zones: start from an empty wall.
  sql('truncate frames cascade')
  const before = await wallNow(viaPsql)
  assert.equal(before.milestones.zones[1].last, null)
  assert.equal(before.milestones.firstWaveLast, null)

  // Sell the Chambers out, then the Arteries up to just past the opening of wave 2.
  const fill = (zone: number, lo: number, hi: number, inner: { min: number; max: number } | null, limit: number) => sql(
    `insert into frames (x, y, size, zone, price_cents, name, status, paid_at)
     select x, y, 1, ${zone}, 100, 'Bulk', 'active', now()
     from generate_series(${lo}, ${hi}) gx(x), generate_series(${lo}, ${hi}) gy(y)
     where heart_area(x, y) = 0
       ${inner ? `and not (x between ${inner.min} and ${inner.max} and y between ${inner.min} and ${inner.max})` : ''}
            order by x, y limit ${limit}`,
  )
  fill(1, z1.min, z1.max, null, z1.capacity)
  fill(2, z2.min, z2.max, z1, unlockAt - z1.capacity + 5)
  fill(3, 210, 215, null, 3)
  // A hidden frame still counts.
  sql(`update frames set status = 'hidden' where id = (select max(id) from frames where zone = 2)`)

  const now = await wallNow(viaPsql)
  const rows = JSON.parse(sql(
    `select coalesce(json_agg(json_build_object('number', number, 'x', x, 'y', y, 'size', size)), '[]')
     from frames where status in ('active', 'hidden')`,
  )) as { number: number; x: number; y: number; size: number }[]
  assert.deepEqual(now.milestones, milestonesOf(rows))
  assert.equal(now.sold[1], z1.capacity)
  assert.ok(now.milestones.zones[1].last !== null, 'the Chambers are sold out')
  assert.ok(now.milestones.firstWaveLast !== null, 'wave 2 is open')
  assert.equal(now.milestones.zones[3].first, Number(sql(`select min(number) from frames where zone = 3 and status in ('active', 'hidden')`)))
})
