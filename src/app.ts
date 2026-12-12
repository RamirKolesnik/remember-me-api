import Fastify, { type FastifyInstance } from 'fastify'
import cors from '@fastify/cors'
import type pg from 'pg'
import type { Config } from './config.ts'
import type { CaptchaVerifier } from './adapters/captcha.ts'
import type { PaymentProvider } from './adapters/payments.ts'
import type { Moderator } from './adapters/moderation.ts'
import type { Stories } from './stories.ts'
import { wallNow, type WallNow } from './milestones.ts'
import { cached, type Cached } from './http/cache.ts'
import { communityRoutes } from './routes/communities.ts'
import { frameRoutes } from './routes/frames.ts'
import { giftRoutes } from './routes/gifts.ts'
import { meRoutes } from './routes/me.ts'
import { photoRoutes } from './routes/photos.ts'
import { profileRoutes } from './routes/profiles.ts'
import { reservationRoutes } from './routes/reservations.ts'
import { sandboxRoutes } from './routes/sandbox.ts'
import { wallRoutes } from './routes/wall.ts'

export type Deps = {
  config: Config
  db: pg.Pool
  captcha: CaptchaVerifier
  payments: PaymentProvider
  moderator: Moderator
  stories: Stories
}

/** What every route plugin gets: the deps, plus answers shared between plugins. */
export type RouteDeps = Deps & {
  /** Sales per zone and milestones, shared a few seconds: every open wall polls prices. */
  wall: Cached<void, WallNow>
}

const PRICING_TTL_MS = 3_000

/** logger: false keeps tests quiet. */
export async function buildApp(deps: Deps, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const { config, db, payments, moderator, stories } = deps
  const app = Fastify({ logger: opts.logger ?? true, trustProxy: true, bodyLimit: 64 * 1024 })
  // PUT and DELETE: the owner's profile.
  await app.register(cors, { origin: config.corsOrigins, methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'] })

  app.get('/health', async () => {
    await db.query('select 1')
    return { ok: true, payments: payments.name, moderation: moderator.name }
  })

  const routeDeps: RouteDeps = { ...deps, wall: cached(PRICING_TTL_MS, () => wallNow(db)) }
  for (const routes of [
    wallRoutes, frameRoutes, photoRoutes, reservationRoutes, meRoutes, profileRoutes, communityRoutes, giftRoutes,
  ]) {
    await app.register(routes, routeDeps)
  }

  if (payments.name === 'sandbox') {
    await app.register(sandboxRoutes, { db, frontendUrl: config.frontendUrl, onActivated: () => stories.kick() })
  }

  return app
}
