// Photos: a base64 data URL in JSON, at most ~400 KB of image. The website
// resizes photos to 512 px before upload. Kept in Postgres for now.
import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import type { PhotoAnswer } from '../domain/api.ts'
import { parsePhotoDataUrl } from '../domain/photo.ts'
import { fail } from '../http/errors.ts'
import { photoUrl } from '../http/frames.ts'
import { photoKeySchema } from '../http/schemas.ts'

export async function photoRoutes(app: FastifyInstance, { config, db, moderator }: RouteDeps) {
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
    if (!parsed.ok) return reply.code(422).send(fail(parsed.error))
    const verdict = await moderator.checkImage(parsed.mime, parsed.data)
    if (!verdict.approved) return reply.code(422).send(fail('rejected_by_moderation', { reason: verdict.reason }))
    const key = randomBytes(12).toString('base64url')
    await db.query('insert into photos (id, mime, data) values ($1, $2, $3)', [key, parsed.mime, parsed.data])
    return reply.code(201).send({ photoKey: key, url: photoUrl(config.publicUrl, key) } satisfies PhotoAnswer)
  })

  app.get<{ Params: { key: string } }>('/photos/:key', {
    schema: { params: { type: 'object', properties: { key: photoKeySchema } } },
  }, async (req, reply) => {
    const { rows } = await db.query<{ mime: string; data: Buffer }>('select mime, data from photos where id = $1', [req.params.key])
    if (!rows[0]) return reply.code(404).send(fail('not_found'))
    reply.header('cache-control', 'public, max-age=31536000, immutable')
    reply.header('x-content-type-options', 'nosniff')
    return reply.type(rows[0].mime).send(rows[0].data)
  })
}
