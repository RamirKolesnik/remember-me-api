// The ranking of buyers (ranks.ts): its top, and the owner key's own place.
// Countries and communities have their own tops: /wall/countries, /communities.
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import type { MyRankAnswer } from '../domain/api.ts'
import { fail } from '../http/errors.ts'
import { ownerOf } from '../http/owner.ts'
import { ranks } from '../ranks.ts'

export async function rankRoutes(app: FastifyInstance, { db, photoBase }: RouteDeps) {
  const { buyers, rankOf } = ranks(db, photoBase)

  app.get<{ Querystring: { limit: number } }>('/ranks/buyers', {
    schema: {
      querystring: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
      },
    },
  }, async (req, reply) => {
    const body = await buyers(req.query.limit)
    reply.header('cache-control', 'public, max-age=15')
    return body
  })

  app.get('/me/rank', async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(db, req)
    if (!owner) return reply.code(401).send(fail('owner_key_required'))
    return (await rankOf(owner)) satisfies MyRankAnswer
  })
}
