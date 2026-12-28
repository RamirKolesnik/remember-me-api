// Route tests: the app answers through app.inject() (no network) on a throwaway
// database, created and migrated from TEST_DATABASE_URL like db.test.ts:
//   TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres npm test
// Tests run in order and share the wall: each scenario builds on the last.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { FastifyInstance, InjectOptions } from 'fastify'
import pg from 'pg'
import { buildApp } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import { createCaptcha } from '../src/adapters/captcha.ts'
import { createModerator } from '../src/adapters/moderation.ts'
import { createPayments } from '../src/adapters/payments.ts'
import { migrate } from '../src/db/migrate.ts'
import type { ObjectStore } from '../src/adapters/storage.ts'
import { moveToStore } from '../src/moveToStore.ts'
import { OWNER_HEADER } from '../src/http/owner.ts'
import { createStories, type Stories } from '../src/stories.ts'

const admin = process.env.TEST_DATABASE_URL
const skip = admin ? false : 'TEST_DATABASE_URL is not set'
const dbName = `rm_routes_${process.pid}`

const API = 'http://api.test'
const SITE = 'https://example.test/site'
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const GIVER = '11111111-1111-4111-8111-111111111111'
const GETTER = '22222222-2222-4222-8222-222222222222'
const HEAD = '33333333-3333-4333-8333-333333333333'
const MEMBER = '44444444-4444-4444-8444-444444444444'
const CENTER = '55555555-5555-4555-8555-555555555555'
const LATE = '66666666-6666-4666-8666-666666666666'

let db: pg.Pool
let stories: Stories
/** No payment provider: what a fresh deploy without one answers. */
let bare: FastifyInstance
/** PAYMENT_PROVIDER=sandbox: the fake checkout. */
let shop: FastifyInstance

function configOf(url: string, paymentProvider: string): Config {
  return {
    port: 0, host: '127.0.0.1', databaseUrl: url, corsOrigins: ['http://localhost:3000'],
    reservationMinutes: 15, captchaSecret: '', paymentProvider, publicUrl: API, frontendUrl: SITE, storySiteLabel: 'test', storage: null,
  }
}

async function appOf(url: string, paymentProvider: string, store: ObjectStore | null = null, stories_ = stories): Promise<FastifyInstance> {
  return buildApp({
    config: configOf(url, paymentProvider), db, stories: stories_, store,
    captcha: createCaptcha('', { warn() {} }),
    payments: createPayments(paymentProvider, API),
    moderator: createModerator(),
  }, { logger: false })
}

before(async () => {
  if (!admin) return
  const server = new pg.Client({ connectionString: admin })
  await server.connect()
  await server.query(`create database ${dbName}`)
  await server.end()
  const u = new URL(admin)
  u.pathname = `/${dbName}`
  const url = u.toString()
  await migrate(url)
  db = new pg.Pool({ connectionString: url, max: 4 })
  stories = createStories({ db, store: null, siteLabel: 'test', log: { info() {}, error() {} } })
  bare = await appOf(url, '')
  shop = await appOf(url, 'sandbox')
})

after(async () => {
  if (!admin) return
  await stories?.idle()
  await bare?.close()
  await shop?.close()
  await db?.end()
  const server = new pg.Client({ connectionString: admin })
  await server.connect()
  await server.query(`drop database if exists ${dbName} with (force)`)
  await server.end()
})

interface Call {
  body?: object
  /** Owner key (x-owner-key). */
  key?: string
  /** Country from the CDN (cf-ipcountry). */
  country?: string
  /** The client's address: holds are one per address. */
  ip?: string
  headers?: Record<string, string>
}

function call(app: FastifyInstance, method: InjectOptions['method'], url: string, c: Call = {}) {
  const headers: Record<string, string> = { ...c.headers }
  if (c.key) headers[OWNER_HEADER] = c.key
  if (c.country) headers['cf-ipcountry'] = c.country
  return app.inject({ method, url, headers, remoteAddress: c.ip, ...(c.body ? { payload: c.body } : {}) })
}
const get = (app: FastifyInstance, url: string, c?: Call) => call(app, 'GET', url, c)

/** GET that must answer 200; its JSON. */
async function json(app: FastifyInstance, url: string, c?: Call) {
  const res = await get(app, url, c)
  assert.equal(res.statusCode, 200, `${url}: ${res.body}`)
  return res.json()
}

/** Press "Pay" on the sandbox checkout. */
const pay = (id: number) => shop.inject({
  method: 'POST', url: `/sandbox/checkout/${id}/pay`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: '',
})

/** Hold a spot and pay for it; the frame's id. */
async function buy(body: object, key?: string): Promise<number> {
  const res = await call(shop, 'POST', '/reservations', { body, key })
  assert.equal(res.statusCode, 201, res.body)
  const id = res.json().id as number
  assert.equal((await pay(id)).statusCode, 303)
  return id
}

const isJpeg = (b: Buffer) => b.subarray(0, 3).toString('hex') === 'ffd8ff'

// Shared between the scenarios below.
let photoKey = ''
let first = 0
let firstNumber = 0
let gift = 0
let giftToken = ''

test('health', { skip }, async () => {
  assert.deepEqual(await json(bare, '/health'), { ok: true, payments: 'none', moderation: 'none', storage: 'db' })
  assert.equal((await json(shop, '/health')).payments, 'sandbox')
})

test('an empty wall: prices, waves, counts', { skip }, async () => {
  assert.equal((await json(bare, '/price?x=520&y=498')).priceCents, 2900)
  assert.equal((await json(bare, '/price?x=400&y=400&size=1')).priceUsd, 2.99)
  // Only the center (wave 1) is open at launch.
  assert.equal((await json(bare, '/price?x=10&y=10')).error, 'zone_closed')
  assert.equal((await json(bare, '/price?x=500&y=500')).error, 'heart_not_for_sale')
  assert.equal((await get(bare, '/price?x=2000&y=1')).statusCode, 400)
  const p = await json(bare, '/wall/pricing')
  assert.equal(p.foundersLeft, 1000)
  assert.equal(p.milestones.firstWaveLast, null)
  assert.deepEqual(await json(bare, '/wall/stats'), { frames: 0, cellsTaken: 0, cellsLeft: 1004004 })
  assert.deepEqual(await json(bare, '/communities'), { total: 0, communities: [] })
  assert.equal((await get(bare, '/communities/1')).statusCode, 404)
  assert.deepEqual(await json(bare, '/wall/holds'), { holds: [] })
  // Everything an open wall polls, in one request; slow parts only on request.
  const live = await json(bare, '/wall/live?since=0')
  assert.deepEqual([live.recent, live.unwrapped, live.pricing.foundersLeft], [[], [], 1000])
  assert.ok(live.now > 0)
  assert.equal(live.countries, undefined)
  const slow = await json(bare, '/wall/live?slow=1')
  assert.deepEqual(slow.communities, { total: 0, communities: [] })
  assert.deepEqual(slow.countries, await json(bare, '/wall/countries'))
  assert.equal((await get(bare, '/wall/live?recent=500')).statusCode, 400)
})

test('no payment provider: holds are refused', { skip }, async () => {
  const res = await call(bare, 'POST', '/reservations', { body: { x: 400, y: 400, size: 1, name: 'Ci' } })
  assert.equal(res.statusCode, 503)
  assert.equal(res.json().error, 'payments_unavailable')
})

test('photos: upload, then served for good', { skip }, async () => {
  const res = await call(shop, 'POST', '/photos', { body: { dataUrl: PNG } })
  assert.equal(res.statusCode, 201, res.body)
  photoKey = res.json().photoKey
  assert.equal(res.json().url, `${API}/photos/${photoKey}`)
  const img = await get(shop, `/photos/${photoKey}`)
  assert.equal(img.statusCode, 200)
  assert.equal(img.headers['content-type'], 'image/png')
  assert.match(String(img.headers['cache-control']), /immutable/)
  assert.equal((await call(shop, 'POST', '/photos', { body: { dataUrl: 'data:text/plain;base64,aGk=' } })).statusCode, 422)
  assert.equal((await get(shop, '/photos/AAAAAAAAAAAAAAAA')).statusCode, 404)
})

test('holds: what is refused', { skip }, async () => {
  const hold = (body: object) => call(shop, 'POST', '/reservations', { body, ip: '10.0.0.9' })
  // Outer rings are not on sale yet.
  assert.equal((await hold({ x: 10, y: 10, name: 'Early' })).statusCode, 422)
  // Only 1x1 frames are sold.
  assert.equal((await hold({ x: 400, y: 400, size: 2, name: 'Big' })).statusCode, 400)
  assert.equal((await hold({ x: 500, y: 500, name: 'Heart' })).json().error, 'heart_not_for_sale')
  assert.equal((await hold({ x: 400, y: 400 })).json().error, 'name_required')
  assert.equal((await hold({ x: 400, y: 400, name: 'see me.com' })).json().error, 'links_not_allowed')
  assert.equal((await hold({ x: 400, y: 400, name: 'A', photoKey: 'AAAAAAAAAAAAAAAA' })).json().error, 'unknown_photo')
})

test('a sandbox purchase: hold, checkout, pay, frame', { skip }, async () => {
  const res = await call(shop, 'POST', '/reservations', {
    country: 'UZ', body: { x: 400, y: 400, name: 'Ci Buyer', note: 'hi @ci', photoKey },
  })
  assert.equal(res.statusCode, 201, res.body)
  const hold = res.json()
  first = hold.id
  assert.equal(hold.priceCents, 299)
  assert.equal(hold.checkoutUrl, `${API}/sandbox/checkout/${first}`)
  assert.equal(hold.giftToken, null)
  assert.deepEqual(await json(shop, '/wall/holds'), { holds: [{ x: 400, y: 400, size: 1 }] })
  // Nobody else gets the held cell.
  const taken = await call(shop, 'POST', '/reservations', { body: { x: 400, y: 400, name: 'Late' }, ip: '10.0.0.2' })
  assert.equal(taken.statusCode, 409)
  assert.equal(taken.json().error, 'spot_taken')
  // Same client, second hold: refused and pointed back to the first.
  const again = await call(shop, 'POST', '/reservations', { body: { x: 410, y: 410, size: 1, name: 'Again' } })
  assert.equal(again.statusCode, 409)
  assert.deepEqual(again.json(), { error: 'hold_exists', holdId: first, checkoutUrl: `${API}/sandbox/checkout/${first}` })
  // Not on the wall until paid.
  assert.equal((await get(shop, `/frames/${first}`)).statusCode, 404)

  const page = await get(shop, `/sandbox/checkout/${first}`)
  assert.match(page.body, /TEST PAYMENT/)
  assert.match(page.body, /Ci Buyer/)
  const paid = await pay(first)
  assert.equal(paid.statusCode, 303)
  assert.equal(paid.headers.location, `${SITE}/immortalize/done?id=${first}&status=paid`)
  // Paying twice does not pay again.
  assert.equal((await pay(first)).headers.location, `${SITE}/immortalize/done?id=${first}&status=expired`)
  assert.match((await get(shop, `/sandbox/checkout/${first}`)).body, /This hold is active/)
  assert.equal((await get(shop, '/sandbox/checkout/999999')).statusCode, 404)

  const frame = await json(shop, `/frames/${first}`)
  assert.equal(frame.name, 'Ci Buyer')
  assert.equal(frame.note, 'hi @ci')
  assert.equal(frame.photoUrl, `${API}/photos/${photoKey}`)
  assert.equal(frame.country, 'UZ')
  assert.equal(frame.gift, null)
  assert.equal(frame.community, null)
  assert.equal(frame.storyUrl, `${API}/frames/${first}/story.jpg`)
  assert.ok(Number.isInteger(frame.number) && frame.number > 0)
  firstNumber = frame.number
  assert.equal((await json(shop, `/frames/by-number/${firstNumber}`)).id, first)
  assert.equal((await get(shop, '/frames/by-number/999999')).statusCode, 404)
  assert.deepEqual(await json(shop, '/wall/holds'), { holds: [] })
})

test('the wall after the first purchase', { skip }, async () => {
  assert.deepEqual(await json(shop, '/wall/stats'), { frames: 1, cellsTaken: 1, cellsLeft: 1004003 })
  // The newest frame leads the "Just immortalized" feed.
  assert.deepEqual((await json(shop, '/wall/recent?limit=3')).frames.map((f: { id: number }) => f.id), [first])
  assert.equal((await get(shop, '/wall/recent?limit=500')).statusCode, 400)
  const win = await json(shop, '/wall/frames?x0=390&y0=390&x1=410&y1=410')
  assert.deepEqual(win.frames.map((f: { id: number }) => f.id), [first])
  assert.deepEqual((await json(shop, '/wall/frames?x0=0&y0=0&x1=10&y1=10')).frames, [])
  assert.equal((await get(shop, '/wall/frames?x0=10&y0=0&x1=0&y1=10')).statusCode, 400)
  assert.equal((await get(shop, '/wall/frames?x0=0&y0=0&x1=1000&y1=1000')).statusCode, 400)
  // The light wall: the same frame as columns, no note or date.
  const whole = win.frames[0]
  assert.deepEqual(await json(shop, '/wall/cells'), {
    photoBase: `${API}/photos/`,
    id: [first], number: [firstNumber], x: [whole.x], y: [whole.y], size: [whole.size],
    name: [whole.name], photo: [whole.photoUrl ? whole.photoUrl.slice(`${API}/photos/`.length) : ''],
    country: [whole.country ?? ''], gift: [0], community: [0], communities: [],
    paidBase: Math.floor(Date.parse(whole.placedAt) / 1000), paid: [0],
  })
  const p =await json(shop, '/wall/pricing')
  assert.equal(p.foundersLeft, 999)
  // The first frame on the wall is the first in its zone.
  const zone = (await json(shop, `/frames/${first}`)).zone
  assert.equal(p.milestones.zones[zone].first, firstNumber)
  const live = await json(shop, '/wall/live?recent=3')
  assert.deepEqual(live.recent.map((f: { id: number }) => f.id), [first])
  assert.deepEqual(live.pricing, p)
})

test('countries', { skip }, async () => {
  // The buyer's country is kept and counted.
  assert.deepEqual((await json(shop, '/wall/countries')).countries, [{ code: 'UZ', count: 1 }])
  assert.deepEqual(await call(shop, 'POST', '/sandbox/countries/fill').then((r) => r.json()), { filled: 0 })
  assert.equal((await json(shop, '/me/country', { country: 'DE' })).country, 'DE')
  assert.equal((await json(shop, '/me/country')).country, null)
})

test('story cards', { skip }, async () => {
  const card = await get(shop, `/frames/${first}/story.jpg`)
  assert.equal(card.statusCode, 200)
  assert.equal(card.headers['content-type'], 'image/jpeg')
  assert.ok(isJpeg(card.rawPayload))
  assert.equal((await get(shop, '/frames/999999/story.jpg')).statusCode, 404)
})

test('reports', { skip }, async () => {
  assert.equal((await call(shop, 'POST', `/frames/${first}/reports`, { body: { reason: 'spam' } })).statusCode, 202)
  assert.equal((await call(shop, 'POST', '/frames/999999/reports', { body: {} })).statusCode, 404)
})

test('a gift: paid with the giver\'s key, wrapped until its link is used', { skip }, async () => {
  assert.equal((await get(shop, '/me/frames')).statusCode, 401)
  const res = await call(shop, 'POST', '/reservations', { key: GIVER, country: 'UZ', body: { x: 430, y: 430, gift: true, name: 'Ignored' } })
  assert.equal(res.statusCode, 201, res.body)
  gift = res.json().id
  giftToken = res.json().giftToken
  assert.match(giftToken, /^[A-Za-z0-9_-]{32}$/)
  assert.equal((await get(shop, `/gifts/${giftToken}`)).statusCode, 404, 'not paid yet')
  assert.match((await get(shop, `/sandbox/checkout/${gift}`)).body, /A gift/)
  assert.equal((await pay(gift)).statusCode, 303)

  const wrapped = await json(shop, `/frames/${gift}`)
  assert.equal(wrapped.gift, 'wrapped')
  assert.deepEqual([wrapped.name, wrapped.note, wrapped.photoUrl, wrapped.country], ['', '', null, null])
  assert.ok(wrapped.number > 0)
  assert.equal((await get(shop, `/frames/${gift}/story.jpg`)).statusCode, 404)
  const giver = await json(shop, '/me/frames', { key: GIVER })
  assert.deepEqual(giver.frames, [])
  assert.deepEqual(giver.gifts.map((g: { id: number; giftToken: string }) => [g.id, g.giftToken]), [[gift, giftToken]])
  assert.deepEqual(giver.opened, [])
  assert.equal((await json(shop, `/gifts/${giftToken}`)).gift, 'wrapped')
  assert.equal((await get(shop, '/gifts/short')).statusCode, 400)
})

test('a gift is unwrapped once, and becomes the recipient\'s', { skip }, async () => {
  const since = Date.now() - 60_000
  const unwrap = (body: object, key?: string) => call(shop, 'POST', `/gifts/${giftToken}/unwrap`, { body, key, country: 'BR' })
  assert.equal((await unwrap({ name: 'see me.com' }, GETTER)).statusCode, 422)
  const res = await unwrap({ name: 'Gift Getter', note: 'thanks', photoKey }, GETTER)
  assert.equal(res.statusCode, 200, res.body)
  assert.equal(res.json().gift, 'unwrapped')
  assert.equal(res.json().storyUrl, `${API}/frames/${gift}/story.jpg`)
  const frame = await json(shop, `/frames/${gift}`)
  assert.equal(frame.name, 'Gift Getter')
  assert.equal(frame.country, 'BR')
  // Open walls learn about the unwrapped gift.
  const fresh = await json(shop, `/wall/unwrapped?since=${since}`)
  assert.deepEqual(fresh.frames.map((f: { id: number }) => f.id), [gift])
  assert.ok(fresh.now >= since)
  assert.deepEqual((await json(shop, `/wall/unwrapped?since=${Date.now() + 60_000}`)).frames, [])
  assert.deepEqual((await json(shop, `/wall/live?since=${since}`)).unwrapped.map((f: { id: number }) => f.id), [gift])
  assert.deepEqual((await json(shop, `/wall/live?since=${fresh.now}`)).unwrapped, [])
  const twice = await unwrap({ name: 'Twice' })
  assert.equal(twice.statusCode, 409)
  assert.equal(twice.json().error, 'gift_unwrapped')
  assert.deepEqual((await json(shop, '/me/frames', { key: GETTER })).frames.map((f: { id: number }) => f.id), [gift])
  // An opened gift leaves the giver's list: it's the recipient's now. The
  // giver learns only its zone and when it was opened.
  const giver = await json(shop, '/me/frames', { key: GIVER })
  assert.deepEqual(giver.gifts, [])
  assert.deepEqual(giver.opened.map((g: { zone: number }) => g.zone), [frame.zone])
  assert.ok(Date.parse(giver.opened[0].openedAt) >= since)
  assert.ok(isJpeg((await get(shop, `/frames/${gift}/story.jpg`)).rawPayload))
})

test('profiles: one per key from its first frame, always public', { skip }, async () => {
  const put = (key: string, body: object) => call(shop, 'PUT', '/me/profile', { key, body })
  assert.equal((await get(shop, '/me/profile')).statusCode, 401)
  // The giver owns no frame now (the gift is the recipient's): no profile.
  assert.deepEqual(await json(shop, '/me/profile', { key: GIVER }), { profile: null })
  assert.equal((await put(GIVER, { handle: 'giver', name: 'Giver' })).json().error, 'no_frames')

  // The recipient's profile made itself when the gift was unwrapped: hb<number>, the frame's name and photo.
  const giftNumber = (await json(shop, `/frames/${gift}`)).number
  const made = await json(shop, '/me/profile', { key: GETTER })
  assert.deepEqual([made.profile.handle, made.profile.name, made.profile.bio], [`hb${giftNumber}`, 'Gift Getter', ''])
  assert.equal(made.profile.photoUrl, `${API}/photos/${photoKey}`)
  assert.deepEqual([made.photoFrameId, made.ownPhoto], [gift, false])
  assert.deepEqual(made.profile.frames.map((f: { id: number }) => f.id), [gift])
  assert.equal('giftsGiven' in made.profile, false, 'gifts given are never on a profile')
  assert.deepEqual(await json(shop, `/frames/${gift}/profile`), { handle: `hb${giftNumber}`, name: 'Gift Getter', frames: 1 })

  assert.equal((await json(shop, '/handles/admin')).error, 'handle_reserved')
  assert.equal((await json(shop, '/handles/getter')).available, true)
  assert.equal((await put(GETTER, { handle: 'getter', name: 'G', bio: 'see getter.com' })).json().error, 'links_not_allowed')
  assert.equal((await put(GETTER, { handle: 'getter', name: 'G', photoKey: 'NoSuchPhoto12' })).json().error, 'unknown_photo')

  // Neither photoKey nor photoFrameId: the picture stays as it is.
  const saved = await put(GETTER, { handle: '@Getter', name: 'Gift Getter', bio: 'hi @ci' })
  assert.equal(saved.statusCode, 200, saved.body)
  assert.deepEqual([saved.json().profile.handle, saved.json().photoFrameId], ['getter', gift])
  const profile = await json(shop, '/profiles/getter')
  assert.deepEqual(profile.frames.map((f: { id: number }) => f.id), [gift])
  assert.equal('giftsGiven' in profile, false)
  assert.equal((await json(shop, '/profiles/@GETTER')).bio, 'hi @ci')
  assert.equal((await get(shop, `/profiles/hb${giftNumber}`)).statusCode, 404, 'the first handle is free again')
  assert.deepEqual(await json(shop, `/frames/${gift}/profile`), { handle: 'getter', name: 'Gift Getter', frames: 1 })
  assert.equal((await json(shop, '/handles/getter')).error, 'handle_taken')
  assert.equal((await json(shop, '/handles/getter', { key: GETTER })).available, true, 'your own handle')
  assert.equal((await get(shop, '/profiles/nobody_here')).statusCode, 404)

  // Its own picture, uploaded like a frame's photo; then a frame's again.
  const own = (await call(shop, 'POST', '/photos', { body: { dataUrl: PNG } })).json().photoKey
  const withOwn = await put(GETTER, { handle: 'getter', name: 'Gift Getter', bio: 'hi @ci', photoKey: own })
  assert.deepEqual([withOwn.json().ownPhoto, withOwn.json().photoFrameId], [true, null])
  assert.equal((await json(shop, '/profiles/getter')).photoUrl, `${API}/photos/${own}`)
  const kept = await put(GETTER, { handle: 'getter', name: 'Gift G.', bio: 'hi @ci' })
  assert.equal(kept.json().ownPhoto, true, 'kept while only the words change')
  const back = await put(GETTER, { handle: 'getter', name: 'Gift Getter', bio: 'hi @ci', photoFrameId: gift })
  assert.deepEqual([back.json().ownPhoto, back.json().photoFrameId], [false, gift])
  assert.equal((await json(shop, '/profiles/getter')).photoUrl, `${API}/photos/${photoKey}`)

  // CORS lets the site PUT.
  const preflight = await shop.inject({
    method: 'OPTIONS', url: '/me/profile', headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'PUT' },
  })
  assert.match(String(preflight.headers['access-control-allow-methods']), /PUT/)

  // Always public: there is no taking it down.
  assert.equal((await call(shop, 'DELETE', '/me/profile', { key: GETTER })).statusCode, 404)
  assert.equal((await json(shop, `/frames/${gift}/profile`)).handle, 'getter')
})

test('communities: nine settle round a frame, then its owner names it', { skip }, async () => {
  const name = (key: string, body: object) => call(shop, 'PUT', '/me/communities', { key, body })
  const head = await buy({ x: 440, y: 440, name: 'Head' }, HEAD)
  const near = (x: number, y: number, extra: object = {}) =>
    buy({ x, y, name: 'N', source: 'nearby', sourceFrameId: head, ...extra }, MEMBER)
  for (const [x, y] of [[439, 439], [440, 439], [441, 439], [439, 440], [441, 440], [439, 441], [440, 441], [441, 441]] as const) {
    await near(x, y)
  }
  const members = async () => (await json(shop, '/me/frames', { key: HEAD })).frames[0].members
  assert.equal(await members(), 8)
  assert.equal((await name(HEAD, { frameId: head, name: 'Ci Owls' })).statusCode, 422, '8 is not more than 8')
  // A gift next door never joins.
  await near(438, 440, { gift: true })
  assert.equal(await members(), 8)
  const ninth = await near(442, 440, { name: 'Ninth' })
  assert.equal((await name(MEMBER, { frameId: head, name: 'Ci Owls' })).statusCode, 403, 'not the head\'s owner')
  assert.equal((await name(MEMBER, { frameId: ninth, name: 'Ci Owls' })).statusCode, 422, 'a member never heads one')
  assert.equal((await name(HEAD, { frameId: head, name: 'owls.com' })).statusCode, 422)
  assert.equal((await name(HEAD, { frameId: head, name: 'Ci Owls', photoKey: 'nope' })).json().error, 'unknown_photo')
  // Before it has a name the member already sees the group they settled in.
  const nameless = (await json(shop, '/me/frames', { key: MEMBER })).groups
  assert.equal(nameless.length, 1)
  assert.deepEqual([nameless[0].id, nameless[0].name, nameless[0].members, nameless[0].head.id], [null, null, 10, head])
  assert.equal(nameless[0].frameIds.length, 9)
  assert.equal(nameless[0].frameIds.at(-1), ninth)
  assert.deepEqual((await json(shop, '/me/frames', { key: HEAD })).groups, [], 'its own head is not in it')

  const res = await name(HEAD, { frameId: head, name: '  Ci   Owls ', description: 'Up late' })
  assert.equal(res.statusCode, 200, res.body)
  const c = res.json()
  assert.equal(c.name, 'Ci Owls')
  assert.equal(c.description, 'Up late')
  assert.deepEqual([c.members, c.place, c.of], [10, 1, 1])
  assert.deepEqual([c.photoUrl, c.ownPhoto], [null, false], 'the head has no photo')
  assert.deepEqual([c.frameIds.length, c.frameIds[0], c.frameIds.at(-1)], [10, head, ninth])
  const top = await json(shop, '/communities')
  assert.equal(top.total, 1)
  assert.deepEqual([top.communities[0].id, top.communities[0].name, top.communities[0].members], [c.id, 'Ci Owls', 10])
  assert.deepEqual((await json(shop, '/wall/live?slow=1')).communities, top)
  // The search: by any part of the name, any case; total is every community.
  const search = async (q: string) => json(shop, `/communities?q=${encodeURIComponent(q)}`)
  assert.deepEqual(await search('owl'), top)
  assert.deepEqual(await search('  CI   OWLS '), top)
  assert.deepEqual(await search('çï öwl'), top, 'accents aside')
  assert.deepEqual(await search('xyz'), { total: 1, communities: [] })
  assert.deepEqual(await search('   '), top, 'blank: the top')
  assert.equal((await get(shop, `/communities?q=${'x'.repeat(81)}`)).statusCode, 400)
  assert.equal((await json(shop, `/communities/${c.id}`)).name, 'Ci Owls')
  assert.equal((await json(shop, `/frames/${ninth}`)).community, c.id)
  assert.equal((await json(shop, `/frames/${head}`)).community, c.id)
  assert.equal((await json(shop, `/frames/${first}`)).community, null)
  // The light wall says the same (a fresh app: its answer is not cached yet).
  const fresh = await appOf(String(db.options.connectionString), '')
  const cells = await json(fresh, '/wall/cells')
  await fresh.close()
  const communityIn = (id: number) => cells.community[cells.id.indexOf(id)]
  assert.deepEqual([communityIn(head), communityIn(ninth), communityIn(first)], [c.id, c.id, 0])
  assert.deepEqual(cells.communities, [{ id: c.id, head, photo: '' }])
  const mine = await json(shop, '/me/frames', { key: HEAD })
  assert.deepEqual(mine.communities, [
    { id: c.id, headFrameId: head, name: 'Ci Owls', description: 'Up late', photoUrl: null, ownPhoto: false, members: 10 },
  ])
  const [group] = (await json(shop, '/me/frames', { key: MEMBER })).groups
  assert.deepEqual([group.id, group.name, group.description, group.members], [c.id, 'Ci Owls', 'Up late', 10])
  // Its own picture: taken, kept when left out, taken off with null.
  const own = `${API}/photos/${photoKey}`
  const pictured = (await name(HEAD, { frameId: head, name: 'Ci Owls', photoKey })).json()
  assert.deepEqual([pictured.photoUrl, pictured.ownPhoto], [own, true])
  assert.equal((await json(shop, '/communities')).communities[0].photoUrl, own)
  // Renaming keeps it.
  const renamed = (await name(HEAD, { frameId: head, name: 'Ci Night Owls' })).json()
  assert.deepEqual([renamed.id, renamed.name, renamed.photoUrl], [c.id, 'Ci Night Owls', own])
  const bared = (await name(HEAD, { frameId: head, name: 'Ci Night Owls', photoKey: null })).json()
  assert.deepEqual([bared.photoUrl, bared.ownPhoto], [null, false])
})

test('ranks: buyers by the zones of what they bought for themselves', { skip }, async () => {
  await buy({ x: 520, y: 498, name: 'Center', photoKey }, CENTER)
  await buy({ x: 360, y: 360, name: 'Late' }, LATE)
  // A fresh app each time: the ranking is shared a few seconds.
  const url = String(db.options.connectionString)
  const ask = async (path: string, key?: string) => {
    const app = await appOf(url, '')
    try { return await get(app, path, { key }) } finally { await app.close() }
  }
  const top = async (q = '') => (await ask(`/ranks/buyers${q}`)).json()

  // One in the Chambers beats nine in the Arteries. Head and Late are equal: Head was first.
  // Not there: whoever only gave a gift or opened one, and a frame bought without a key.
  const all = await top()
  assert.equal(all.total, 4)
  assert.deepEqual(all.buyers.map((b: { place: number; name: string; points: number }) => [b.place, b.name, b.points]),
    [[1, 'Center', 100], [2, 'N', 90], [3, 'Head', 10], [4, 'Late', 10]])
  assert.deepEqual(all.buyers.map((b: { zones: object }) => b.zones),
    [{ 1: 1, 2: 0, 3: 0, 4: 0 }, { 1: 0, 2: 9, 3: 0, 4: 0 }, { 1: 0, 2: 1, 3: 0, 4: 0 }, { 1: 0, 2: 1, 3: 0, 4: 0 }])
  assert.deepEqual([all.buyers[0].photoUrl, all.buyers[2].photoUrl], [`${API}/photos/${photoKey}`, null])
  assert.equal((await json(shop, `/profiles/${all.buyers[0].handle}`)).name, 'Center', 'the handle opens the profile')
  assert.deepEqual(await top('?limit=2'), { total: 4, buyers: all.buyers.slice(0, 2) })
  assert.equal((await ask('/ranks/buyers?limit=0')).statusCode, 400)

  // The owner's own place.
  assert.equal((await ask('/me/rank')).statusCode, 401)
  assert.deepEqual((await ask('/me/rank', LATE)).json(), { rank: all.buyers[3], of: 4 })
  assert.deepEqual((await ask('/me/rank', GIVER)).json(), { rank: null, of: 4 }, 'gifts given count for nobody')
  assert.deepEqual((await ask('/me/rank', GETTER)).json(), { rank: null, of: 4 }, 'nor do gifts opened')

  // A hidden frame takes its points with it.
  const { rows } = await db.query<{ id: string }>("update frames set status = 'hidden' where x = 520 and y = 498 returning id")
  assert.deepEqual((await top()).buyers.map((b: { place: number; name: string }) => [b.place, b.name]), [[1, 'N'], [2, 'Head'], [3, 'Late']])
  await db.query("update frames set status = 'active' where id = $1", [rows[0]!.id])
})

test('cancel frees the spot', { skip }, async () => {
  const res = await call(shop, 'POST', '/reservations', { body: { x: 420, y: 420, size: 1, name: 'Quitter' } })
  assert.equal(res.statusCode, 201, res.body)
  const cancel = await shop.inject({
    method: 'POST', url: `/sandbox/checkout/${res.json().id}/cancel`,
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: '',
  })
  assert.equal(cancel.statusCode, 303)
  assert.equal(cancel.headers.location, `${SITE}/immortalize/spot?cancelled=1`)
  const next = await call(shop, 'POST', '/reservations', { body: { x: 420, y: 420, size: 1, name: 'Next' } })
  assert.equal(next.statusCode, 201, next.body)
  assert.ok(next.json().checkoutUrl)
})

test('payment webhook: refused without a provider, ignored by the sandbox', { skip }, async () => {
  const hook = (app: FastifyInstance) => app.inject({
    method: 'POST', url: '/webhooks/payments', headers: { 'content-type': 'application/json' }, payload: '{"type":"test"}',
  })
  assert.equal((await hook(bare)).statusCode, 503)
  const res = await hook(shop)
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { ok: true })
})

/** A bucket in memory, read by browsers at CDN. */
const CDN = 'https://cdn.test'
function memoryStore() {
  const objects = new Map<string, { data: Buffer; mime: string; cacheControl: string }>()
  const reads: string[] = []
  const store: ObjectStore = {
    url: (key) => `${CDN}/${key}`,
    async put(key, data, opts) { objects.set(key, { data, ...opts }) },
    async get(key) { reads.push(key); return objects.get(key)?.data ?? null },
  }
  return { store, objects, reads }
}

test('object storage: old bytes move to the bucket, new ones go straight there', { skip }, async () => {
  const mem = memoryStore()
  const cloudStories = createStories({ db, store: mem.store, siteLabel: 'test', log: { info() {}, error() {} } })
  const cloud = await appOf(String(db.options.connectionString), 'sandbox', mem.store, cloudStories)
  try {
    assert.equal((await json(cloud, '/health')).storage, 's3')
    // What was in Postgres moves; a second run finds nothing left.
    const moved = await moveToStore(db, mem.store)
    assert.ok(moved.photos >= 1 && moved.stories >= 1, JSON.stringify(moved))
    assert.deepEqual(await moveToStore(db, mem.store), { photos: 0, stories: 0 })
    assert.equal((await db.query('select 1 from photos where data is not null')).rowCount, 0)
    assert.equal(mem.objects.get(`photos/${photoKey}`)?.mime, 'image/png')
    assert.match(String(mem.objects.get(`photos/${photoKey}`)?.cacheControl), /immutable/)

    // Links point at the bucket; old API links redirect there.
    assert.equal((await json(cloud, `/frames/${first}`)).photoUrl, `${CDN}/photos/${photoKey}`)
    assert.equal((await json(cloud, '/wall/cells')).photoBase, `${CDN}/photos/`)
    const old = await get(cloud, `/photos/${photoKey}`)
    assert.equal(old.statusCode, 301)
    assert.equal(old.headers.location, `${CDN}/photos/${photoKey}`)
    assert.equal((await get(cloud, '/photos/AAAAAAAAAAAAAAAA')).statusCode, 404)

    // A new photo: bytes in the bucket, only the row in Postgres.
    const up = await call(cloud, 'POST', '/photos', { body: { dataUrl: PNG } })
    assert.equal(up.statusCode, 201, up.body)
    const key = up.json().photoKey
    assert.equal(up.json().url, `${CDN}/photos/${key}`)
    assert.ok(mem.objects.has(`photos/${key}`))
    assert.equal((await db.query('select data from photos where id = $1', [key])).rows[0].data, null)

    // Story cards: the moved one redirects to the bucket.
    const moved1 = await get(cloud, `/frames/${first}/story.jpg`)
    assert.equal(moved1.statusCode, 302)
    assert.match(String(moved1.headers.location), new RegExp(`^${CDN}/stories/${first}-[A-Za-z0-9_-]{12}\\.jpg$`))
    assert.ok(isJpeg(mem.objects.get(String(moved1.headers.location).slice(CDN.length + 1))!.data))
    // Drawn again: the photo is read from the bucket, the card gets a new name there.
    await db.query('delete from frame_stories where frame_id = $1', [gift])
    const fresh = await get(cloud, `/frames/${gift}/story.jpg`)
    assert.equal(fresh.statusCode, 200)
    assert.ok(isJpeg(fresh.rawPayload))
    assert.ok(mem.reads.includes(`photos/${photoKey}`), 'the gift photo came from the bucket')
    const again = await get(cloud, `/frames/${gift}/story.jpg`)
    assert.equal(again.statusCode, 302)
    assert.notEqual(again.headers.location, moved1.headers.location)
    // An unknown frame: still nothing.
    assert.equal((await get(cloud, '/frames/999999/story.jpg')).statusCode, 404)
  } finally {
    await cloudStories.idle()
    await cloud.close()
  }
})
