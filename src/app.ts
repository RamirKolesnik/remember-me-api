import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import cors from '@fastify/cors'
import { createHash, randomBytes } from 'node:crypto'
import type pg from 'pg'
import type { Config } from './config.ts'
import type { CaptchaVerifier } from './adapters/captcha.ts'
import type { PaymentProvider } from './adapters/payments.ts'
import type { Moderator } from './adapters/moderation.ts'
import { sandboxRoutes } from './routes/sandbox.ts'
import type { Stories } from './stories.ts'
import { wallNow, type WallNow } from './milestones.ts'
import { parsePhotoDataUrl } from './domain/photo.ts'
import { rankCountries } from './domain/country.ts'
import { countryOf } from './geo.ts'
import { BIO_MAX, handleError, normalizeHandle, PROFILE_NAME_MAX } from './domain/profile.ts'
import {
  canFound, COMMUNITY_ABOUT_MAX, COMMUNITY_NAME_MAX, communityTextError, SOURCE_KINDS, tidyName, type SourceKind,
} from './domain/community.ts'
import {
  containsLink, FRAME_SIZE, HEART_CELLS, NAME_MAX, NOTE_MAX, NOTHING_SOLD, placementError, pricing, WALL_SIZE, zoneOfCell,
  zonePrice, type Sold, type ZoneId,
} from './domain/wall.ts'

export interface Deps {
  config: Config
  db: pg.Pool
  captcha: CaptchaVerifier
  payments: PaymentProvider
  moderator: Moderator
  stories: Stories
}

interface FrameRow {
  id: string
  number: number | null
  x: number
  y: number
  size: number
  zone: number
  name: string
  note: string
  photo_key: string | null
  country: string | null
  paid_at: Date | null
  gift_state: 'wrapped' | 'unwrapped' | null
  community: string | null
}

// community: the named community the frame belongs to, as a member or as its head.
const FRAME_COLUMNS = `id, number, x, y, size, zone, name, note, photo_key, country, paid_at, gift_state,
  (select c.id from communities c where c.head_frame = coalesce(frames.community_root, frames.id)) as community`
/** Owner keys are random UUIDs (v4) made by the site and sent in this header. */
const OWNER_HEADER = 'x-owner-key'
const OWNER_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const GIFT_TOKEN = '^[A-Za-z0-9_-]{32,64}$'
const MAX_VIEW_CELLS = 250_000 // a 500x500 window at most per request
const RECENT_MAX = 30
const RECENT_TTL_MS = 3_000
const PRICING_TTL_MS = 3_000
const COUNTRIES_TTL_MS = 30_000

export async function buildApp(deps: Deps): Promise<FastifyInstance> {
  const { config, db, captcha, payments, moderator, stories } = deps
  const app = Fastify({ logger: true, trustProxy: true, bodyLimit: 64 * 1024 })
  // PUT and DELETE: the owner's profile.
  await app.register(cors, { origin: config.corsOrigins, methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'] })

  const toFrame = (r: FrameRow) => ({
    id: Number(r.id), number: r.number, x: r.x, y: r.y, size: r.size, zone: r.zone,
    name: r.name, note: r.note,
    photoUrl: r.photo_key ? `${config.publicUrl}/photos/${r.photo_key}` : null,
    country: r.country,
    placedAt: r.paid_at,
    // 'wrapped': a gift box on the wall, no name or photo yet.
    gift: r.gift_state,
    community: r.community ? Number(r.community) : null,
  })

  /** The owner behind the request's key, made on first use; null without a valid key. */
  async function ownerOf(req: FastifyRequest): Promise<string | null> {
    const raw = req.headers[OWNER_HEADER]
    const key = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    if (!OWNER_KEY.test(key)) return null
    const hash = createHash('sha256').update(key).digest()
    const { rows } = await db.query<{ id: string }>('select owner_of($1) as id', [hash])
    return rows[0]?.id ?? null
  }

  async function photoExists(key: string | undefined): Promise<boolean> {
    if (!key) return true
    const { rowCount } = await db.query('select 1 from photos where id = $1', [key])
    return !!rowCount
  }

  /**
   * Frames sold per zone. Frames are forever (hidden ones keep their cells),
   * so these only grow, and so do prices and open waves.
   */
  async function soldNow(): Promise<Sold> {
    const { rows } = await db.query<{ zone: number; n: string }>(
      `select zone, count(*) as n from frames
       where status in ('active', 'hidden') and zone between 1 and 4 group by zone`,
    )
    const sold: Record<ZoneId, number> = { ...NOTHING_SOLD }
    for (const r of rows) sold[r.zone as ZoneId] = Number(r.n)
    return sold
  }
  // Every open wall polls prices: share one answer (sales and milestones) for a few seconds.
  let wallCache: { at: number; wall: Promise<WallNow> } | null = null
  function wallShared(): Promise<WallNow> {
    const now = Date.now()
    if (!wallCache || now - wallCache.at > PRICING_TTL_MS) {
      const wall = wallNow(db)
      wallCache = { at: now, wall }
      wall.catch(() => { wallCache = null })
    }
    return wallCache.wall
  }

  app.get('/health', async () => {
    await db.query('select 1')
    return { ok: true, payments: payments.name, moderation: moderator.name }
  })

  app.get('/wall/stats', async () => {
    const { rows } = await db.query<{ frames: string; cells: string }>(
      // The heart's frame holds only the cells of its drawing, not its whole box.
      `select count(*) as frames, coalesce(sum(case when zone = 0 then $1 else size * size end), 0) as cells
       from frames where status = 'active'`,
      [HEART_CELLS],
    )
    const frames = Number(rows[0]?.frames ?? 0), cells = Number(rows[0]?.cells ?? 0)
    return { frames, cellsTaken: cells, cellsLeft: WALL_SIZE * WALL_SIZE - cells }
  })

  app.get<{ Querystring: { x0: number; y0: number; x1: number; y1: number } }>('/wall/frames', {
    schema: {
      querystring: {
        type: 'object',
        required: ['x0', 'y0', 'x1', 'y1'],
        properties: {
          x0: { type: 'integer', minimum: 0, maximum: WALL_SIZE - 1 },
          y0: { type: 'integer', minimum: 0, maximum: WALL_SIZE - 1 },
          x1: { type: 'integer', minimum: 0, maximum: WALL_SIZE - 1 },
          y1: { type: 'integer', minimum: 0, maximum: WALL_SIZE - 1 },
        },
      },
    },
  }, async (req, reply) => {
    const { x0, y0, x1, y1 } = req.query
    if (x1 < x0 || y1 < y0) return reply.code(400).send({ error: 'bad_window' })
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_VIEW_CELLS) return reply.code(400).send({ error: 'window_too_large' })
    const { rows } = await db.query<FrameRow>(
      `select ${FRAME_COLUMNS} from frames
       where status = 'active' and x <= $3 and x + size - 1 >= $1 and y <= $4 and y + size - 1 >= $2`,
      [x0, y0, x1, y1],
    )
    return { frames: rows.map(toFrame) }
  })

  // "Just immortalized": the newest live frames, newest first. Every open wall
  // polls this, so one answer is shared for a few seconds instead of hitting
  // the database per visitor. Hidden frames are not active, so they drop out.
  const recentCache = new Map<number, { at: number; body: Promise<{ frames: ReturnType<typeof toFrame>[] }> }>()
  app.get<{ Querystring: { limit: number } }>('/wall/recent', {
    schema: {
      querystring: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: RECENT_MAX, default: 12 } },
      },
    },
  }, async (req, reply) => {
    const { limit } = req.query
    const now = Date.now()
    let hit = recentCache.get(limit)
    if (!hit || now - hit.at > RECENT_TTL_MS) {
      const body = db.query<FrameRow>(
        `select ${FRAME_COLUMNS} from frames
         where status = 'active' and number is not null
         order by number desc limit $1`,
        [limit],
      ).then(({ rows }) => ({ frames: rows.map(toFrame) }))
      hit = { at: now, body }
      recentCache.set(limit, hit)
      body.catch(() => recentCache.delete(limit))
    }
    reply.header('cache-control', 'public, max-age=5')
    return hit.body
  })

  // Gifts unwrapped since a moment (ms since epoch): open walls poll this so a
  // gift box turns into its recipient's frame without a reload. Answers with
  // the server's clock, to pass back as the next `since`.
  app.get<{ Querystring: { since: number } }>('/wall/unwrapped', {
    schema: {
      querystring: {
        type: 'object',
        required: ['since'],
        properties: { since: { type: 'integer', minimum: 0 } },
      },
    },
  }, async (req, reply) => {
    const now = Date.now()
    // Never further back than a day: a wall open that long reloads anyway.
    const since = Math.max(req.query.since, now - 86_400_000)
    const { rows } = await db.query<FrameRow>(
      `select ${FRAME_COLUMNS} from frames
       where gift_state = 'unwrapped' and status = 'active' and unwrapped_at > to_timestamp($1 / 1000.0)
       order by unwrapped_at limit 200`,
      [since],
    )
    reply.header('cache-control', 'no-store')
    return { now, frames: rows.map(toFrame) }
  })

  // Where buyers come from: live frames per country, most first. Countries
  // change slowly, so one answer is shared for half a minute.
  let countriesCache: { at: number; body: Promise<ReturnType<typeof rankCountries>> } | null = null
  app.get('/wall/countries', async (_req, reply) => {
    const now = Date.now()
    if (!countriesCache || now - countriesCache.at > COUNTRIES_TTL_MS) {
      const body = db.query<{ country: string | null; n: string }>(
        `select country, count(*) as n from frames where status = 'active' group by country`,
      ).then(({ rows }) => rankCountries(rows.map((r) => ({ country: r.country, n: Number(r.n) }))))
      countriesCache = { at: now, body }
      body.catch(() => { countriesCache = null })
    }
    reply.header('cache-control', 'public, max-age=30')
    return countriesCache.body
  })

  // The visitor's own country, so the site can offer "Your country" in the
  // country search. Worked out per request; nothing is stored.
  app.get('/me/country', async (req, reply) => {
    reply.header('cache-control', 'private, max-age=3600')
    return { country: await countryOf(req.headers, req.ip) }
  })

  // Where prices and waves stand. The site works the rest out with the same
  // rules (wall.ts): current price, next price, frames left at this price,
  // which waves are open and how close the next one is.
  app.get('/wall/pricing', async (_req, reply) => {
    const { sold, milestones } = await wallShared()
    const p = pricing(sold)
    reply.header('cache-control', 'public, max-age=5')
    return {
      sold,
      zones: p.zones.map((z) => ({
        id: z.zone.id, open: z.open, sold: z.sold, capacity: z.zone.capacity, step: z.step,
        priceCents: z.priceCents, nextPriceCents: z.nextPriceCents, leftAtPrice: z.leftAtPrice,
      })),
      waves: p.waves,
      foundersLeft: p.foundersLeft,
      // For the tags: first wave, first in zone, last spot (see tagsOf in wall.ts).
      milestones,
    }
  })

  /** Cells that are on hold right now, so the spot picker can show them as taken. */
  app.get('/wall/holds', async () => {
    const { rows } = await db.query<{ x: number; y: number; size: number }>(
      `select x, y, size from frames where status = 'reserved'`,
    )
    return { holds: rows }
  })

  const idParams = { type: 'object', properties: { id: { type: 'integer', minimum: 1 } } }

  app.get<{ Params: { id: number } }>('/frames/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { rows } = await db.query<FrameRow>(
      `select ${FRAME_COLUMNS} from frames where id = $1 and status = 'active'`, [req.params.id],
    )
    if (!rows[0]) return reply.code(404).send({ error: 'not_found' })
    return { ...toFrame(rows[0]), storyUrl: `${config.publicUrl}/frames/${rows[0].id}/story.jpg` }
  })

  // Frames as people know them: by the number on their story card ("#4,812").
  app.get<{ Params: { number: number } }>('/frames/by-number/:number', {
    schema: { params: { type: 'object', properties: { number: { type: 'integer', minimum: 1 } } } },
  }, async (req, reply) => {
    const { rows } = await db.query<FrameRow>(
      `select ${FRAME_COLUMNS} from frames where number = $1 and status = 'active'`, [req.params.number],
    )
    if (!rows[0]) return reply.code(404).send({ error: 'not_found' })
    return { ...toFrame(rows[0]), storyUrl: `${config.publicUrl}/frames/${rows[0].id}/story.jpg` }
  })

  // The 9:16 story card. Frames never change, so the picture can be cached for good.
  app.get<{ Params: { id: number } }>('/frames/:id/story.jpg', { schema: { params: idParams } }, async (req, reply) => {
    let story
    try {
      story = await stories.get(req.params.id)
    } catch (err) {
      if ((err as Error).message === 'story_busy') {
        return reply.code(503).header('retry-after', '2').send({ error: 'busy' })
      }
      throw err
    }
    if (!story) return reply.code(404).send({ error: 'not_found' })
    // Short public cache: an admin may still hide the frame.
    reply.header('cache-control', 'public, max-age=3600')
    reply.header('x-content-type-options', 'nosniff')
    reply.header('content-disposition', `inline; filename="remember-me-${req.params.id}.jpg"`)
    return reply.type(story.mime).send(story.data)
  })

  // Every frame on sale is 1x1. `size` is still accepted, but only as 1.
  const sizeSchema = { type: 'integer', enum: [FRAME_SIZE] }
  const cellSchema = { type: 'integer', minimum: 0, maximum: WALL_SIZE - 1 }

  app.get<{ Querystring: { x: number; y: number } }>('/price', {
    schema: {
      querystring: {
        type: 'object',
        required: ['x', 'y'],
        properties: { x: cellSchema, y: cellSchema, size: sizeSchema },
      },
    },
  }, async (req) => {
    const { x, y } = req.query
    const error = placementError(x, y)
    if (error) return { error }
    const z = zonePrice(pricing((await wallShared()).sold), zoneOfCell(x, y).id)
    if (!z.open) return { error: 'zone_closed', wave: z.zone.wave }
    return {
      priceCents: z.priceCents, priceUsd: z.priceCents / 100, zone: z.zone.id,
      nextPriceCents: z.nextPriceCents, leftAtPrice: z.leftAtPrice,
    }
  })

  // Photos: a base64 data URL in JSON, at most ~400 KB of image. The website
  // resizes photos to 512 px before upload.
  app.post<{ Body: { dataUrl: string } }>('/photos', {
    bodyLimit: 600 * 1024,
    schema: {
      body: {
        type: 'object',
        required: ['dataUrl'],
        additionalProperties: false,
        properties: { dataUrl: { type: 'string', maxLength: 560_000 } },
      },
    },
  }, async (req, reply) => {
    const parsed = parsePhotoDataUrl(req.body.dataUrl)
    if (!parsed.ok) return reply.code(422).send({ error: parsed.error })
    const verdict = await moderator.checkImage(parsed.mime, parsed.data)
    if (!verdict.approved) return reply.code(422).send({ error: 'rejected_by_moderation', reason: verdict.reason })
    const key = randomBytes(12).toString('base64url')
    await db.query('insert into photos (id, mime, data) values ($1, $2, $3)', [key, parsed.mime, parsed.data])
    return reply.code(201).send({ photoKey: key, url: `${config.publicUrl}/photos/${key}` })
  })

  app.get<{ Params: { key: string } }>('/photos/:key', {
    schema: { params: { type: 'object', properties: { key: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,40}$' } } } },
  }, async (req, reply) => {
    const { rows } = await db.query<{ mime: string; data: Buffer }>('select mime, data from photos where id = $1', [req.params.key])
    if (!rows[0]) return reply.code(404).send({ error: 'not_found' })
    reply.header('cache-control', 'public, max-age=31536000, immutable')
    reply.header('x-content-type-options', 'nosniff')
    return reply.type(rows[0].mime).send(rows[0].data)
  })

  interface ReserveBody {
    x: number; y: number; size?: number
    /** Not needed for a gift: the recipient names it when they unwrap it. */
    name?: string; note?: string; photoKey?: string; captchaToken?: string
    gift?: boolean
    /** Where the buyer came from: "Claim a spot nearby" or "Join this community" on that frame. */
    source?: SourceKind; sourceFrameId?: number
  }

  app.post<{ Body: ReserveBody }>('/reservations', {
    schema: {
      body: {
        type: 'object',
        required: ['x', 'y'],
        additionalProperties: false,
        properties: {
          x: cellSchema, y: cellSchema, size: sizeSchema,
          name: { type: 'string', maxLength: NAME_MAX },
          note: { type: 'string', maxLength: NOTE_MAX },
          photoKey: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,40}$' },
          captchaToken: { type: 'string', maxLength: 4096 },
          gift: { type: 'boolean' },
          source: { type: 'string', enum: [...SOURCE_KINDS] },
          sourceFrameId: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body
    const gift = b.gift === true
    // Both or neither. A source that is not a live frame is dropped by reserve_frame.
    const source = b.source && b.sourceFrameId ? { kind: b.source, frame: b.sourceFrameId } : null
    // A gift carries no name, note or photo: the recipient adds them.
    const name = gift ? '' : (b.name ?? '').trim()
    const note = gift ? '' : (b.note ?? '').trim()
    const photoKey = gift ? undefined : b.photoKey
    const placement = placementError(b.x, b.y)
    if (placement) return reply.code(422).send({ error: placement })
    if (!gift && !name) return reply.code(422).send({ error: 'name_required' })
    if (containsLink(name) || containsLink(note)) return reply.code(422).send({ error: 'links_not_allowed' })
    if (!(await photoExists(photoKey))) return reply.code(422).send({ error: 'unknown_photo' })
    if (!(await captcha.verify(b.captchaToken, req.ip))) return reply.code(403).send({ error: 'captcha_failed' })
    if (!payments.configured) return reply.code(503).send({ error: 'payments_unavailable' })

    // The heart is never sold here: placementError refuses any spot on it.
    // The price is the zone's current step, from a fresh count. Two buyers on
    // the very edge of a step may both get the lower price; that is fine.
    const z = zonePrice(pricing(await soldNow()), zoneOfCell(b.x, b.y).id)
    if (!z.open) return reply.code(422).send({ error: 'zone_closed', wave: z.zone.wave })
    const zone = z.zone.id
    const price = z.priceCents

    const owner = await ownerOf(req)
    const giftToken = gift ? randomBytes(24).toString('base64url') : null
    let id: string
    try {
      // The frame joins the source's group here if it touches it (never a gift).
      const { rows } = await db.query<{ id: string }>(
        'select reserve_frame($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) as id',
        [b.x, b.y, FRAME_SIZE, zone, price, name, note, photoKey ?? null, req.ip, config.reservationMinutes, owner, giftToken,
          source?.kind ?? null, source?.frame ?? null],
      )
      id = rows[0]!.id
    } catch (err) {
      const e = err as { code?: string; message?: string }
      if (e.code === 'P0001' && e.message === 'spot_taken') return reply.code(409).send({ error: 'spot_taken' })
      if (e.code === 'P0001' && e.message === 'hold_exists') {
        // Point the buyer back to the hold they already have.
        const { rows } = await db.query<{ id: string }>(
          `select id from frames where holder = $1 and status = 'reserved'`, [req.ip],
        )
        // TODO: store each hold's checkout URL once a real provider is wired.
        const holdId = rows[0]?.id
        const checkoutUrl = holdId && payments.name === 'sandbox' ? `${config.publicUrl}/sandbox/checkout/${holdId}` : null
        return reply.code(409).send({ error: 'hold_exists', holdId: holdId ? Number(holdId) : null, checkoutUrl })
      }
      throw err
    }
    // Only the country is kept. A failed lookup leaves it unknown. A gift
    // takes the recipient's country when it is unwrapped, not the giver's.
    const country = gift ? null : await countryOf(req.headers, req.ip)
    if (country) await db.query('update frames set country = $1 where id = $2', [country, id])

    const expiresAt = new Date(Date.now() + config.reservationMinutes * 60_000)
    const checkout = await payments.createCheckout({
      frameId: id, priceCents: price, expiresAt,
      description: `The Living Wall — ${gift ? 'gift' : 'frame'} at (${b.x}, ${b.y})`,
    })
    return reply.code(201).send({
      id: Number(id), priceCents: price, priceUsd: price / 100, zone, expiresAt, checkoutUrl: checkout.url,
      // The gift link (/gift/<token>) works once the gift is paid.
      giftToken,
    })
  })

  // Webhooks need the raw body to check the provider's signature.
  await app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body))
    scope.post('/webhooks/payments', async (req, reply) => {
      if (!payments.configured) return reply.code(503).send({ error: 'payments_unavailable' })
      const event = await payments.parseWebhook(req.headers, String(req.body ?? ''))
      if (!event) return reply.code(200).send({ ok: true })
      const { rows } = await db.query<{ ok: boolean }>('select activate_frame($1, $2) as ok', [event.frameId, event.paymentRef])
      if (!rows[0]?.ok) {
        // Paid after the hold was released: needs a refund. Logged for now.
        req.log.error({ event }, 'payment for a released hold')
      } else {
        stories.kick()
      }
      return { ok: true }
    })
  })

  if (payments.name === 'sandbox') {
    await app.register(sandboxRoutes, { db, frontendUrl: config.frontendUrl, onActivated: () => stories.kick() })
  }

  // The visitor's own frames and the gifts they gave that are still wrapped,
  // by owner key. An opened gift is the recipient's: it leaves the giver's
  // list, and the giver never sees the recipient's frame through it.
  app.get('/me/frames', async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(req)
    if (!owner) return reply.code(401).send({ error: 'owner_key_required' })
    const { rows } = await db.query<FrameRow & {
      gifted_by: string | null; owner_id: string | null; gift_token: string | null; community_root: string | null; members: number
    }>(
      // members: the frame's group (people who settled round it), the frame not counted.
      `select ${FRAME_COLUMNS}, owner_id, gifted_by, gift_token, community_root,
              case when community_root is null then group_size(id) else 0 end as members
       from frames
       where status = 'active' and (owner_id = $1 or (gifted_by = $1 and gift_state = 'wrapped'))
       order by number`, [owner],
    )
    const { rows: heads } = await db.query<{ id: string; head_frame: string; name: string; description: string }>(
      `select c.id, c.head_frame, c.name, c.description from communities c
       join frames f on f.id = c.head_frame where f.owner_id = $1 and f.status = 'active' order by c.id`, [owner],
    )
    return {
      // A frame in someone else's group can't head one: inGroup.
      frames: rows.filter((r) => r.owner_id === owner).map((r) => ({
        ...toFrame(r), members: r.members, inGroup: r.community_root !== null,
      })),
      gifts: rows.filter((r) => r.gifted_by === owner && r.gift_state === 'wrapped').map((r) => ({
        ...toFrame(r),
        giftToken: r.gift_token,
      })),
      communities: heads.map((c) => ({ id: Number(c.id), headFrameId: Number(c.head_frame), name: c.name, description: c.description })),
    }
  })

  // Public profiles (opt-in): a handle, a name, a bio and the frames the owner
  // chose to show. Without one, nothing ties an owner's frames together.
  interface ProfileRow {
    owner_id: string; handle: string; name: string; bio: string
    photo_frame: string | null; hidden: string[]; created_at: Date
  }
  const PROFILE_COLUMNS = 'owner_id, handle, name, bio, photo_frame, hidden, created_at'

  /** What a profile page shows. Gifts given are days only: never which frame they became. */
  async function profileView(p: ProfileRow) {
    const { rows: frames } = await db.query<FrameRow & { beat_at: Date | null }>(
      `select ${FRAME_COLUMNS}, coalesce(unwrapped_at, paid_at) as beat_at from frames
       where status = 'active' and owner_id = $1 and not (id = any($2::bigint[]))
       order by beat_at, number`,
      [p.owner_id, p.hidden],
    )
    const { rows: gifts } = await db.query<{ day: string }>(
      `select to_char(paid_at at time zone 'UTC', 'YYYY-MM-DD') as day from frames
       where gifted_by = $1 and status = 'active' and paid_at is not null order by paid_at`,
      [p.owner_id],
    )
    const face = frames.find((f) => f.id === p.photo_frame && f.photo_key)
      ?? [...frames].reverse().find((f) => f.photo_key)
    return {
      handle: p.handle,
      name: p.name,
      bio: p.bio,
      photoUrl: face?.photo_key ? `${config.publicUrl}/photos/${face.photo_key}` : null,
      createdAt: p.created_at,
      // Oldest first. beatAt: when the frame became the owner's (paid, or unwrapped for a gift).
      frames: frames.map((r) => ({ ...toFrame(r), beatAt: r.beat_at })),
      giftsGiven: gifts.map((g) => g.day),
    }
  }

  const handleParams = { type: 'object', properties: { handle: { type: 'string', pattern: '^@?[A-Za-z0-9_]{1,40}$' } } }

  app.get<{ Params: { handle: string } }>('/profiles/:handle', { schema: { params: handleParams } }, async (req, reply) => {
    const { rows } = await db.query<ProfileRow>(
      `select ${PROFILE_COLUMNS} from profiles where handle = $1`, [normalizeHandle(req.params.handle)],
    )
    if (!rows[0]) return reply.code(404).send({ error: 'profile_not_found' })
    reply.header('cache-control', 'public, max-age=15')
    return profileView(rows[0])
  })

  // Is this handle free? For the profile form, as the owner types.
  app.get<{ Params: { handle: string } }>('/handles/:handle', { schema: { params: handleParams } }, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    const handle = normalizeHandle(req.params.handle)
    const error = handleError(handle)
    if (error) return { handle, available: false, error }
    const owner = await ownerOf(req)
    const { rows } = await db.query<{ owner_id: string }>('select owner_id from profiles where handle = $1', [handle])
    // Your own handle is "available" to you.
    const available = !rows[0] || rows[0].owner_id === owner
    return available ? { handle, available } : { handle, available, error: 'handle_taken' }
  })

  // The profile a frame's card links to, if its owner has one and shows this frame.
  app.get<{ Params: { id: number } }>('/frames/:id/profile', { schema: { params: idParams } }, async (req, reply) => {
    const { rows } = await db.query<{ handle: string; name: string; frames: string; gifts: string }>(
      `select p.handle, p.name,
              (select count(*) from frames o
               where o.owner_id = p.owner_id and o.status = 'active' and not (o.id = any(p.hidden))) as frames,
              (select count(*) from frames g where g.gifted_by = p.owner_id and g.status = 'active') as gifts
       from frames f join profiles p on p.owner_id = f.owner_id
       where f.id = $1 and f.status = 'active' and not (f.id = any(p.hidden))`,
      [req.params.id],
    )
    reply.header('cache-control', 'public, max-age=15')
    if (!rows[0]) return reply.code(404).send({ error: 'no_profile' })
    const r = rows[0]
    return { handle: r.handle, name: r.name, frames: Number(r.frames), giftsGiven: Number(r.gifts) }
  })

  // The owner's own profile, with what the form needs: hidden frames and the picture's frame.
  app.get('/me/profile', async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(req)
    if (!owner) return reply.code(401).send({ error: 'owner_key_required' })
    const { rows } = await db.query<ProfileRow>(`select ${PROFILE_COLUMNS} from profiles where owner_id = $1`, [owner])
    const p = rows[0]
    if (!p) return { profile: null }
    return {
      profile: await profileView(p),
      photoFrameId: p.photo_frame ? Number(p.photo_frame) : null,
      hiddenFrameIds: p.hidden.map(Number),
    }
  })

  interface ProfileBody { handle: string; name: string; bio?: string; photoFrameId?: number | null; hiddenFrameIds?: number[] }

  // Create or change the owner's profile. Name and bio follow the note's rules: no links.
  app.put<{ Body: ProfileBody }>('/me/profile', {
    schema: {
      body: {
        type: 'object',
        required: ['handle', 'name'],
        additionalProperties: false,
        properties: {
          handle: { type: 'string', maxLength: 40 },
          name: { type: 'string', maxLength: PROFILE_NAME_MAX },
          bio: { type: 'string', maxLength: BIO_MAX },
          photoFrameId: { type: ['integer', 'null'], minimum: 1 },
          hiddenFrameIds: { type: 'array', maxItems: 1000, items: { type: 'integer', minimum: 1 } },
        },
      },
    },
  }, async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(req)
    if (!owner) return reply.code(401).send({ error: 'owner_key_required' })
    const b = req.body
    const handle = normalizeHandle(b.handle)
    const handleErr = handleError(handle)
    if (handleErr) return reply.code(422).send({ error: handleErr })
    const name = b.name.trim()
    const bio = (b.bio ?? '').trim()
    if (!name) return reply.code(422).send({ error: 'name_required' })
    if (containsLink(name) || containsLink(bio)) return reply.code(422).send({ error: 'links_not_allowed' })

    // Only the owner's own live frames can be hidden or be the picture.
    const { rows: own } = await db.query<{ id: string }>(
      `select id from frames where owner_id = $1 and status = 'active'`, [owner],
    )
    if (!own.length) return reply.code(422).send({ error: 'no_frames' })
    const ownIds = new Set(own.map((r) => Number(r.id)))
    const hidden = [...new Set(b.hiddenFrameIds ?? [])].filter((id) => ownIds.has(id))
    if (hidden.length >= ownIds.size) return reply.code(422).send({ error: 'no_frames_shown' })
    const photo = b.photoFrameId && ownIds.has(b.photoFrameId) && !hidden.includes(b.photoFrameId) ? b.photoFrameId : null

    let row: ProfileRow
    try {
      const { rows } = await db.query<ProfileRow>(
        `insert into profiles (owner_id, handle, name, bio, photo_frame, hidden)
         values ($1, $2, $3, $4, $5, $6::bigint[])
         on conflict (owner_id) do update
           set handle = excluded.handle, name = excluded.name, bio = excluded.bio,
               photo_frame = excluded.photo_frame, hidden = excluded.hidden, updated_at = now()
         returning ${PROFILE_COLUMNS}`,
        [owner, handle, name, bio, photo, hidden],
      )
      row = rows[0]!
    } catch (err) {
      const e = err as { code?: string; constraint?: string }
      if (e.code === '23505' && e.constraint === 'profiles_handle_key') return reply.code(409).send({ error: 'handle_taken' })
      throw err
    }
    return {
      profile: await profileView(row),
      photoFrameId: row.photo_frame ? Number(row.photo_frame) : null,
      hiddenFrameIds: row.hidden.map(Number),
    }
  })

  // Take the profile down. The frames stay on the wall, anonymous again.
  app.delete('/me/profile', async (req, reply) => {
    const owner = await ownerOf(req)
    if (!owner) return reply.code(401).send({ error: 'owner_key_required' })
    await db.query('delete from profiles where owner_id = $1', [owner])
    return reply.code(204).send()
  })

  // Communities: patches of frames grown round one frame, its head, and named
  // by the head's owner once more than 8 people settled round it (see
  // domain/community.ts and migration 014). Few rows: sizes are counted on demand.
  interface CommunityRow {
    id: string; name: string; description: string; created_at: Date; head_frame: string
    head_number: number | null; head_name: string; head_photo: string | null
    members: number; place: string; total: string
  }
  const COMMUNITY_TABLE = `
    select t.*, rank() over (order by t.members desc) as place, count(*) over () as total from (
      select c.id, c.name, c.description, c.created_at, c.head_frame,
             h.number as head_number, h.name as head_name, h.photo_key as head_photo,
             1 + group_size(c.head_frame) as members
      from communities c join frames h on h.id = c.head_frame and h.status = 'active'
    ) t`

  /** The plate of a community: its text, size, place in the top and its head. */
  async function communityView(id: number | string) {
    const { rows } = await db.query<CommunityRow>(`select * from (${COMMUNITY_TABLE}) r where id = $1`, [id])
    const c = rows[0]
    if (!c) return null
    const { rows: head } = await db.query<FrameRow>(`select ${FRAME_COLUMNS} from frames where id = $1`, [c.head_frame])
    // The head's profile, if its owner has one that shows this frame.
    const { rows: prof } = await db.query<{ handle: string }>(
      `select p.handle from frames f join profiles p on p.owner_id = f.owner_id
       where f.id = $1 and not (f.id = any(p.hidden))`, [c.head_frame],
    )
    return {
      id: Number(c.id), name: c.name, description: c.description, createdAt: c.created_at,
      members: Number(c.members), place: Number(c.place), of: Number(c.total),
      head: toFrame(head[0]!), headHandle: prof[0]?.handle ?? null,
    }
  }

  // The top: most members first. Every open wall asks, so one answer is shared a little while.
  const topCache = new Map<number, { at: number; body: Promise<unknown> }>()
  app.get<{ Querystring: { limit: number } }>('/communities', {
    schema: {
      querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 } } },
    },
  }, async (req, reply) => {
    const { limit } = req.query
    const now = Date.now()
    let hit = topCache.get(limit)
    if (!hit || now - hit.at > COUNTRIES_TTL_MS / 2) {
      const body = db.query<CommunityRow>(`${COMMUNITY_TABLE} order by place, created_at, id limit $1`, [limit])
        .then(({ rows }) => ({
          total: rows[0] ? Number(rows[0].total) : 0,
          communities: rows.map((c) => ({
            id: Number(c.id), name: c.name, members: Number(c.members), place: Number(c.place),
            head: {
              id: Number(c.head_frame), number: c.head_number, name: c.head_name,
              photoUrl: c.head_photo ? `${config.publicUrl}/photos/${c.head_photo}` : null,
            },
          })),
        }))
      hit = { at: now, body }
      topCache.set(limit, hit)
      body.catch(() => topCache.delete(limit))
    }
    reply.header('cache-control', 'public, max-age=15')
    return hit.body
  })

  app.get<{ Params: { id: number } }>('/communities/:id', { schema: { params: idParams } }, async (req, reply) => {
    const view = await communityView(req.params.id)
    if (!view) return reply.code(404).send({ error: 'community_not_found' })
    reply.header('cache-control', 'public, max-age=15')
    return view
  })

  interface CommunityBody { frameId: number; name: string; description?: string }

  // Name a community, or rename it: only the head frame's owner, and naming
  // only once more than 8 people settled round it. Members can't head one.
  app.put<{ Body: CommunityBody }>('/me/communities', {
    schema: {
      body: {
        type: 'object',
        required: ['frameId', 'name'],
        additionalProperties: false,
        properties: {
          frameId: { type: 'integer', minimum: 1 },
          name: { type: 'string', maxLength: COMMUNITY_NAME_MAX * 2 },
          description: { type: 'string', maxLength: COMMUNITY_ABOUT_MAX * 2 },
        },
      },
    },
  }, async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(req)
    if (!owner) return reply.code(401).send({ error: 'owner_key_required' })
    const b = req.body
    const { rows: own } = await db.query<{ owner_id: string | null; community_root: string | null; status: string }>(
      'select owner_id, community_root, status from frames where id = $1', [b.frameId],
    )
    const f = own[0]
    if (!f || f.status !== 'active' || f.owner_id !== owner) return reply.code(403).send({ error: 'not_your_frame' })
    if (f.community_root) return reply.code(422).send({ error: 'in_a_community' })
    const name = tidyName(b.name)
    const about = (b.description ?? '').trim()
    const textError = communityTextError(name, about)
    if (textError) return reply.code(422).send({ error: textError })

    let id: string
    try {
      const { rows: named } = await db.query<{ id: string }>(
        `update communities set name = $2, description = $3, updated_at = now() where head_frame = $1 returning id`,
        [b.frameId, name, about],
      )
      if (named[0]) {
        id = named[0].id
      } else {
        const { rows: size } = await db.query<{ n: number }>('select group_size($1) as n', [b.frameId])
        const members = size[0]?.n ?? 0
        if (!canFound(members)) return reply.code(422).send({ error: 'too_few_members', members })
        const { rows } = await db.query<{ id: string }>(
          'insert into communities (head_frame, name, description) values ($1, $2, $3) returning id', [b.frameId, name, about],
        )
        id = rows[0]!.id
      }
    } catch (err) {
      const e = err as { code?: string; constraint?: string }
      if (e.code === '23505' && e.constraint === 'communities_name_key') return reply.code(409).send({ error: 'community_name_taken' })
      if (e.code === '23505' && e.constraint === 'communities_head_frame_key') return reply.code(409).send({ error: 'community_exists' })
      throw err
    }
    topCache.clear()
    return communityView(id)
  })

  const tokenParams = { type: 'object', properties: { token: { type: 'string', pattern: GIFT_TOKEN } } }

  // What the gift link opens: the paid spot, wrapped or already unwrapped.
  app.get<{ Params: { token: string } }>('/gifts/:token', { schema: { params: tokenParams } }, async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const { rows } = await db.query<FrameRow>(
      `select ${FRAME_COLUMNS} from frames where gift_token = $1 and status = 'active'`, [req.params.token],
    )
    if (!rows[0]) return reply.code(404).send({ error: 'gift_not_found' })
    return toFrame(rows[0])
  })

  interface UnwrapBody { name: string; note?: string; photoKey?: string; captchaToken?: string }

  // The recipient names their frame: once, like any frame, it never changes after.
  app.post<{ Params: { token: string }; Body: UnwrapBody }>('/gifts/:token/unwrap', {
    schema: {
      params: tokenParams,
      body: {
        type: 'object',
        required: ['name'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: NAME_MAX },
          note: { type: 'string', maxLength: NOTE_MAX },
          photoKey: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,40}$' },
          captchaToken: { type: 'string', maxLength: 4096 },
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body
    const name = b.name.trim()
    const note = (b.note ?? '').trim()
    if (!name) return reply.code(422).send({ error: 'name_required' })
    if (containsLink(name) || containsLink(note)) return reply.code(422).send({ error: 'links_not_allowed' })
    if (!(await photoExists(b.photoKey))) return reply.code(422).send({ error: 'unknown_photo' })
    if (!(await captcha.verify(b.captchaToken, req.ip))) return reply.code(403).send({ error: 'captcha_failed' })
    const owner = await ownerOf(req)
    const country = await countryOf(req.headers, req.ip)
    let id: string
    try {
      const { rows } = await db.query<{ id: string }>(
        'select unwrap_gift($1, $2, $3, $4, $5, $6) as id',
        [req.params.token, name, note, b.photoKey ?? null, owner, country],
      )
      id = rows[0]!.id
    } catch (err) {
      const e = err as { code?: string; message?: string }
      if (e.code === 'P0001' && e.message === 'gift_unwrapped') return reply.code(409).send({ error: 'gift_unwrapped' })
      if (e.code === 'P0001' && e.message === 'gift_not_found') return reply.code(404).send({ error: 'gift_not_found' })
      throw err
    }
    stories.kick()
    const { rows } = await db.query<FrameRow>(`select ${FRAME_COLUMNS} from frames where id = $1`, [id])
    return { ...toFrame(rows[0]!), storyUrl: `${config.publicUrl}/frames/${id}/story.jpg` }
  })

  app.post<{ Params: { id: number }; Body: { reason?: string } }>('/frames/:id/reports', {
    schema: {
      params: idParams,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: { reason: { type: 'string', maxLength: 500 } },
      },
    },
  }, async (req, reply) => {
    const { rowCount } = await db.query(
      `insert into reports (frame_id, reason, reporter)
       select id, $2, $3 from frames where id = $1 and status = 'active'`,
      [req.params.id, req.body?.reason ?? '', req.ip],
    )
    if (!rowCount) return reply.code(404).send({ error: 'not_found' })
    return reply.code(202).send({ ok: true })
  })

  return app
}
