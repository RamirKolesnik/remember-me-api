// The wall as a whole: counts, frames in a window, the feeds open walls poll,
// countries, prices and holds.
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import { rankCountries } from '../domain/country.ts'
import { HEART_CELLS, pricing, WALL_SIZE } from '../domain/wall.ts'
import { cached } from '../http/cache.ts'
import { FRAME_COLUMNS, frameView, type FrameRow } from '../http/frames.ts'

const MAX_VIEW_CELLS = 250_000 // a 500x500 window at most per request
const RECENT_MAX = 30
const RECENT_TTL_MS = 3_000
const COUNTRIES_TTL_MS = 30_000

export async function wallRoutes(app: FastifyInstance, { config, db, wall }: RouteDeps) {
  const toFrame = frameView(config.publicUrl)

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
  const recent = cached(RECENT_TTL_MS, (limit: number) => db.query<FrameRow>(
    `select ${FRAME_COLUMNS} from frames
     where status = 'active' and number is not null
     order by number desc limit $1`,
    [limit],
  ).then(({ rows }) => ({ frames: rows.map(toFrame) })))
  app.get<{ Querystring: { limit: number } }>('/wall/recent', {
    schema: {
      querystring: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: RECENT_MAX, default: 12 } },
      },
    },
  }, async (req, reply) => {
    const body = recent(req.query.limit)
    reply.header('cache-control', 'public, max-age=5')
    return body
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
  const countries = cached(COUNTRIES_TTL_MS, () => db.query<{ country: string | null; n: string }>(
    `select country, count(*) as n from frames where status = 'active' group by country`,
  ).then(({ rows }) => rankCountries(rows.map((r) => ({ country: r.country, n: Number(r.n) })))))
  app.get('/wall/countries', async (_req, reply) => {
    const body = countries()
    reply.header('cache-control', 'public, max-age=30')
    return body
  })

  // Where prices and waves stand. The site works the rest out with the same
  // rules (wall.ts): current price, next price, frames left at this price,
  // which waves are open and how close the next one is.
  app.get('/wall/pricing', async (_req, reply) => {
    const { sold, milestones } = await wall()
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
}
