// One frame: its card (by id or by number), its story picture, reports.
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import type { ApiFrameCard } from '../domain/api.ts'
import { fail } from '../http/errors.ts'
import { FRAME_COLUMNS, frameView, type FrameRow } from '../http/frames.ts'
import { idParams } from '../http/schemas.ts'

export async function frameRoutes(app: FastifyInstance, { config, db, photoBase, stories }: RouteDeps) {
  const toFrame = frameView(photoBase)

  app.get<{ Params: { id: number } }>('/frames/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { rows } = await db.query<FrameRow>(
      `select ${FRAME_COLUMNS} from frames where id = $1 and status = 'active'`, [req.params.id],
    )
    if (!rows[0]) return reply.code(404).send(fail('not_found'))
    return { ...toFrame(rows[0]), storyUrl: `${config.publicUrl}/frames/${rows[0].id}/story.jpg` } satisfies ApiFrameCard
  })

  // Frames as people know them: by the number on their story card ("#4,812").
  app.get<{ Params: { number: number } }>('/frames/by-number/:number', {
    schema: { params: { type: 'object', properties: { number: { type: 'integer', minimum: 1 } } } },
  }, async (req, reply) => {
    const { rows } = await db.query<FrameRow>(
      `select ${FRAME_COLUMNS} from frames where number = $1 and status = 'active'`, [req.params.number],
    )
    if (!rows[0]) return reply.code(404).send(fail('not_found'))
    return { ...toFrame(rows[0]), storyUrl: `${config.publicUrl}/frames/${rows[0].id}/story.jpg` } satisfies ApiFrameCard
  })

  // The 9:16 story card. Frames never change, so the picture can be cached for good.
  app.get<{ Params: { id: number } }>('/frames/:id/story.jpg', { schema: { params: idParams } }, async (req, reply) => {
    let story
    try {
      story = await stories.get(req.params.id)
    } catch (err) {
      if ((err as Error).message === 'story_busy') {
        return reply.code(503).header('retry-after', '2').send(fail('busy'))
      }
      throw err
    }
    if (!story) return reply.code(404).send(fail('not_found'))
    // Short public cache: an admin may still hide the frame.
    reply.header('cache-control', 'public, max-age=3600')
    // In the bucket: the browser fetches it from there (the bucket must allow the site's origin, see README).
    if ('url' in story) return reply.redirect(story.url, 302)
    reply.header('x-content-type-options', 'nosniff')
    reply.header('content-disposition', `inline; filename="remember-me-${req.params.id}.jpg"`)
    return reply.type(story.mime).send(story.data)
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
    if (!rowCount) return reply.code(404).send(fail('not_found'))
    return reply.code(202).send({ ok: true })
  })
}
