import Fastify, { type FastifyInstance } from 'fastify'
import cors from '@fastify/cors'
import type pg from 'pg'
import type { Config } from './config.ts'
import type { CaptchaVerifier } from './adapters/captcha.ts'
import type { PaymentProvider } from './adapters/payments.ts'
import type { Moderator } from './adapters/moderation.ts'
import { photoObject, type ObjectStore } from './adapters/storage.ts'
import type { Stories } from './stories.ts'
import { feeds, type Feeds } from './feeds.ts'
import { communityRoutes } from './routes/communities.ts'
import { frameRoutes } from './routes/frames.ts'
import { giftRoutes } from './routes/gifts.ts'
import { meRoutes } from './routes/me.ts'
import { photoRoutes } from './routes/photos.ts'
import { profileRoutes } from './routes/profiles.ts'
import { rankRoutes } from './routes/ranks.ts'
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
  /** null: photos and story cards stay in Postgres and the API serves them. */
  store: ObjectStore | null
}

/** What every route plugin gets: the deps, plus answers shared between plugins. */
export type RouteDeps = Deps & {
  /** What open walls poll (prices, newest frames, countries, communities' top), shared a few seconds. */
  feeds: Feeds
  /** A photo's link is this plus its key: the bucket's public address, or /photos/ on this API. */
  photoBase: string
}

/** logger: false keeps tests quiet. */
export async function buildApp(deps: Deps, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const { config, db, payments, moderator, stories, store } = deps
  const app = Fastify({ logger: opts.logger ?? true, trustProxy: true, bodyLimit: 64 * 1024 })
  // PUT and DELETE: the owner's profile.
  await app.register(cors, { origin: config.corsOrigins, methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'] })

  app.get('/health', async () => {
    await db.query('select 1')
    return { ok: true, payments: payments.name, moderation: moderator.name, storage: store ? 's3' : 'db' }
  })

  const photoBase = store ? store.url(photoObject('')) : `${config.publicUrl}/photos/`
  const routeDeps: RouteDeps = { ...deps, photoBase, feeds: feeds(db, photoBase) }
  for (const routes of [
    wallRoutes, frameRoutes, photoRoutes, reservationRoutes, meRoutes, profileRoutes, communityRoutes, rankRoutes, giftRoutes,
  ]) {
    await app.register(routes, routeDeps)
  }

  if (payments.name === 'sandbox') {
    await app.register(sandboxRoutes, { db, frontendUrl: config.frontendUrl, onActivated: () => stories.kick() })
  }

  return app
}
