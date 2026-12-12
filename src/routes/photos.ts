// Photos: a base64 data URL in JSON, at most ~400 KB of image. The website
// resizes photos to 512 px before upload. With object storage the bytes go to
// the bucket and links point there; without it they stay in Postgres.
import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import { OBJECT_CACHE, photoObject } from '../adapters/storage.ts'
import type { PhotoAnswer } from '../domain/api.ts'
import { parsePhotoDataUrl } from '../domain/photo.ts'
import { fail } from '../http/errors.ts'
import { photoUrl } from '../http/frames.ts'
import { photoKeySchema } from '../http/schemas.ts'

export async function photoRoutes(app: FastifyInstance, { db, photoBase, moderator, store }: RouteDeps) {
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
    // The bucket first: a row always means the photo can be read.
    if (store) await store.put(photoObject(key), parsed.data, { mime: parsed.mime, cacheControl: OBJECT_CACHE })
    await db.query('insert into photos (id, mime, data) values ($1, $2, $3)', [key, parsed.mime, store ? null : parsed.data])
    return reply.code(201).send({ photoKey: key, url: photoUrl(photoBase, key) } satisfies PhotoAnswer)
  })

  // Links handed out before object storage was on still lead here.
  app.get<{ Params: { key: string } }>('/photos/:key', {
    schema: { params: { type: 'object', properties: { key: photoKeySchema } } },
  }, async (req, reply) => {
    const { rows } = await db.query<{ mime: string; data: Buffer | null }>('select mime, data from photos where id = $1', [req.params.key])
    const row = rows[0]
    if (!row || (!row.data && !store)) return reply.code(404).send(fail('not_found'))
    reply.header('cache-control', OBJECT_CACHE)
    if (!row.data) return reply.redirect(store!.url(photoObject(req.params.key)), 301)
    reply.header('x-content-type-options', 'nosniff')
    return reply.type(row.mime).send(row.data)
  })
}
