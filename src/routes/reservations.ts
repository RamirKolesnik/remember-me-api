// Buying a spot: its price, the hold while the buyer pays, and the payment
// provider's webhook that turns a hold into a live frame.
import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { RouteDeps } from '../app.ts'
import { SOURCE_KINDS, type SourceKind } from '../domain/community.ts'
import {
  containsLink, FRAME_SIZE, NAME_MAX, NOTE_MAX, NOTHING_SOLD, placementError, pricing, zoneOfCell, zonePrice,
  type Sold, type ZoneId,
} from '../domain/wall.ts'
import { countryOf } from '../geo.ts'
import { photoExists } from '../http/frames.ts'
import { ownerOf } from '../http/owner.ts'
import { captchaSchema, cellSchema, photoKeySchema, sizeSchema } from '../http/schemas.ts'

/**
 * Frames sold per zone. Frames are forever (hidden ones keep their cells),
 * so these only grow, and so do prices and open waves.
 */
async function soldNow(db: pg.Pool): Promise<Sold> {
  const { rows } = await db.query<{ zone: number; n: string }>(
    `select zone, count(*) as n from frames
     where status in ('active', 'hidden') and zone between 1 and 4 group by zone`,
  )
  const sold: Record<ZoneId, number> = { ...NOTHING_SOLD }
  for (const r of rows) sold[r.zone as ZoneId] = Number(r.n)
  return sold
}

interface ReserveBody {
  x: number; y: number; size?: number
  /** Not needed for a gift: the recipient names it when they unwrap it. */
  name?: string; note?: string; photoKey?: string; captchaToken?: string
  gift?: boolean
  /** Where the buyer came from: "Claim a spot nearby" or "Join this community" on that frame. */
  source?: SourceKind; sourceFrameId?: number
}

export async function reservationRoutes(app: FastifyInstance, deps: RouteDeps) {
  const { config, db, captcha, payments, stories, feeds: { wall } } = deps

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
    const z = zonePrice(pricing((await wall()).sold), zoneOfCell(x, y).id)
    if (!z.open) return { error: 'zone_closed', wave: z.zone.wave }
    return {
      priceCents: z.priceCents, priceUsd: z.priceCents / 100, zone: z.zone.id,
      nextPriceCents: z.nextPriceCents, leftAtPrice: z.leftAtPrice,
    }
  })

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
          photoKey: photoKeySchema,
          captchaToken: captchaSchema,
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
    if (!(await photoExists(db, photoKey))) return reply.code(422).send({ error: 'unknown_photo' })
    if (!(await captcha.verify(b.captchaToken, req.ip))) return reply.code(403).send({ error: 'captcha_failed' })
    if (!payments.configured) return reply.code(503).send({ error: 'payments_unavailable' })

    // The heart is never sold here: placementError refuses any spot on it.
    // The price is the zone's current step, from a fresh count. Two buyers on
    // the very edge of a step may both get the lower price; that is fine.
    const z = zonePrice(pricing(await soldNow(db)), zoneOfCell(b.x, b.y).id)
    if (!z.open) return reply.code(422).send({ error: 'zone_closed', wave: z.zone.wave })
    const zone = z.zone.id
    const price = z.priceCents

    const owner = await ownerOf(db, req)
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

  // Webhooks need the raw body to check the provider's signature: their own
  // scope, so JSON stays parsed for every other route.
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
}
