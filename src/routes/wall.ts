// The wall as a whole: counts, frames in a window, the feeds open walls poll
// (one by one, or all at once through /wall/live), countries, prices and holds.
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import type { CellsAnswer, FramesAnswer, HoldsAnswer, LiveAnswer, StatsAnswer } from '../domain/api.ts'
import { HEART_CELLS, WALL_SIZE } from '../domain/wall.ts'
import { cached } from '../http/cache.ts'
import { fail } from '../http/errors.ts'
import { FRAME_COLUMNS, frameView, photoUrl, type FrameRow } from '../http/frames.ts'

const MAX_VIEW_CELLS = 250_000 // a 500x500 window at most per request
const RECENT_MAX = 30
const TOP_MAX = 50
/** The whole wall is asked for once per page open: one answer shared a few seconds. */
const CELLS_TTL_MS = 5_000

interface LiveQuery { since: number; recent: number; top: number; slow: 0 | 1 }

export interface CellRow {
  id: string; number: number | null; x: number; y: number; size: number; name: string
  photo_key: string | null; country: string | null; gift_state: 'wrapped' | 'unwrapped' | null; community: string | null
  paid_at: Date | null
}

export interface CellCommunityRow { id: string; head_frame: string; photo_key: string | null }

const GIFT_CODE = { wrapped: 1, unwrapped: 2 } as const

/** Live frames as columns (see CellsAnswer): a fraction of the JSON of /wall/frames. */
export function cellsView(photoBase: string, rows: CellRow[], communities: CellCommunityRow[] = []): CellsAnswer {
  const a: CellsAnswer = {
    photoBase,
    id: [], number: [], x: [], y: [], size: [], name: [], photo: [], country: [], gift: [], community: [],
    communities: communities.map((c) => ({ id: Number(c.id), head: Number(c.head_frame), photo: c.photo_key ?? '' })),
    paidBase: 0, paid: [],
  }
  // Times from the first payment on, so the numbers stay short.
  const secs = rows.map((r) => (r.paid_at ? Math.floor(r.paid_at.getTime() / 1000) : 0))
  a.paidBase = secs.reduce((m, s) => (s && (!m || s < m) ? s : m), 0)
  rows.forEach((r, i) => {
    const gift = r.gift_state ? GIFT_CODE[r.gift_state] : 0
    a.id.push(Number(r.id))
    a.number.push(r.number ?? 0)
    a.x.push(r.x)
    a.y.push(r.y)
    a.size.push(r.size)
    // A wrapped gift has no name yet: it reads "A gift" on the site.
    a.name.push(gift === 1 ? '' : r.name)
    a.photo.push(r.photo_key ?? '')
    a.country.push(r.country ?? '')
    a.gift.push(gift)
    a.community.push(r.community ? Number(r.community) : 0)
    a.paid.push(secs[i] ? secs[i]! - a.paidBase : -1)
  })
  return a
}

export async function wallRoutes(app: FastifyInstance, { config, db, photoBase, feeds }: RouteDeps) {
  const toFrame = frameView(photoBase)

  app.get('/wall/stats', async () => {
    const { rows } = await db.query<{ frames: string; cells: string }>(
      // The heart's frame holds only the cells of its drawing, not its whole box.
      `select count(*) as frames, coalesce(sum(case when zone = 0 then $1 else size * size end), 0) as cells
       from frames where status = 'active'`,
      [HEART_CELLS],
    )
    const frames = Number(rows[0]?.frames ?? 0), cells = Number(rows[0]?.cells ?? 0)
    return { frames, cellsTaken: cells, cellsLeft: WALL_SIZE * WALL_SIZE - cells } satisfies StatsAnswer
  })

  // The whole wall, light: what the site draws it from when it opens. Notes
  // are left out; a card asks for its own (/frames/:id).
  const cells = cached(CELLS_TTL_MS, async () => {
    const [{ rows }, { rows: communities }] = await Promise.all([
      db.query<CellRow>(
        `select id, number, x, y, size, name, photo_key, country, gift_state, paid_at, community
         from frames where status = 'active' order by id`,
      ),
      db.query<CellCommunityRow>(
        `select c.id, c.head_frame, c.photo_key from communities c
         join frames h on h.id = c.head_frame and h.status = 'active' order by c.id`,
      ),
    ])
    return cellsView(photoBase, rows, communities)
  })
  app.get('/wall/cells', async (_req, reply) => {
    const body = await cells()
    reply.header('cache-control', 'public, max-age=5')
    return body
  })

  // Frames in a window, whole (the site loaded the wall this way before /wall/cells).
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
    if (x1 < x0 || y1 < y0) return reply.code(400).send(fail('bad_window'))
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_VIEW_CELLS) return reply.code(400).send(fail('window_too_large'))
    const { rows } = await db.query<FrameRow>(
      `select ${FRAME_COLUMNS} from frames
       where status = 'active' and x <= $3 and x + size - 1 >= $1 and y <= $4 and y + size - 1 >= $2`,
      [x0, y0, x1, y1],
    )
    return { frames: rows.map(toFrame) } satisfies FramesAnswer
  })

  // "Just immortalized": the newest live frames, newest first.
  app.get<{ Querystring: { limit: number } }>('/wall/recent', {
    schema: {
      querystring: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: RECENT_MAX, default: 12 } },
      },
    },
  }, async (req, reply) => {
    const body = feeds.recent(req.query.limit)
    reply.header('cache-control', 'public, max-age=5')
    return body
  })

  // Gifts unwrapped since a moment (ms since epoch), with the server's clock
  // to pass back as the next `since`.
  app.get<{ Querystring: { since: number } }>('/wall/unwrapped', {
    schema: {
      querystring: {
        type: 'object',
        required: ['since'],
        properties: { since: { type: 'integer', minimum: 0 } },
      },
    },
  }, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    return feeds.unwrapped(req.query.since)
  })

  // Where buyers come from: live frames per country, most first.
  app.get('/wall/countries', async (_req, reply) => {
    const body = feeds.countries()
    reply.header('cache-control', 'public, max-age=30')
    return body
  })

  // Where prices and waves stand (see feeds.ts).
  app.get('/wall/pricing', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=5')
    return feeds.pricing()
  })

  // Everything an open wall polls, in one request: prices, the newest frames
  // and the gifts unwrapped since `since` (ms since epoch; pass back the
  // answer's `now`). With slow=1, also countries and the communities' top,
  // which change slowly: the site asks for them about once a minute.
  app.get<{ Querystring: LiveQuery }>('/wall/live', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          since: { type: 'integer', minimum: 0, default: 0 },
          recent: { type: 'integer', minimum: 1, maximum: RECENT_MAX, default: 12 },
          top: { type: 'integer', minimum: 1, maximum: TOP_MAX, default: 10 },
          slow: { type: 'integer', enum: [0, 1], default: 0 },
        },
      },
    },
  }, async (req, reply) => {
    const q = req.query, slow = q.slow === 1
    const [pricing, recent, unwrapped, countries, communities] = await Promise.all([
      feeds.pricing(), feeds.recent(q.recent), feeds.unwrapped(q.since),
      slow ? feeds.countries() : undefined, slow ? feeds.communityTop(q.top) : undefined,
    ])
    reply.header('cache-control', 'no-store')
    return {
      now: unwrapped.now, pricing, recent: recent.frames, unwrapped: unwrapped.frames,
      ...(slow ? { countries, communities } : {}),
    } satisfies LiveAnswer
  })

  /** Cells that are on hold right now, so the spot picker can show them as taken. */
  app.get('/wall/holds', async () => {
    const { rows } = await db.query<{ x: number; y: number; size: number }>(
      `select x, y, size from frames where status = 'reserved'`,
    )
    return { holds: rows } satisfies HoldsAnswer
  })
}
