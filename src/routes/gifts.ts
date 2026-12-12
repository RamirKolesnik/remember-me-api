// Gifts: a paid spot with no name yet, opened by its link (/gift/<token>).
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import type { ApiFrameCard, UnwrapRequest } from '../domain/api.ts'
import { containsLink, NAME_MAX, NOTE_MAX } from '../domain/wall.ts'
import { countryOf } from '../geo.ts'
import { fail } from '../http/errors.ts'
import { FRAME_COLUMNS, frameView, photoExists, type FrameRow } from '../http/frames.ts'
import { ownerOf } from '../http/owner.ts'
import { captchaSchema, photoKeySchema } from '../http/schemas.ts'

const GIFT_TOKEN = '^[A-Za-z0-9_-]{32,64}$'
const tokenParams = { type: 'object', properties: { token: { type: 'string', pattern: GIFT_TOKEN } } }

export async function giftRoutes(app: FastifyInstance, { config, db, photoBase, captcha, stories }: RouteDeps) {
  const toFrame = frameView(photoBase)

  // What the gift link opens: the paid spot, wrapped or already unwrapped.
  app.get<{ Params: { token: string } }>('/gifts/:token', { schema: { params: tokenParams } }, async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const { rows } = await db.query<FrameRow>(
      `select ${FRAME_COLUMNS} from frames where gift_token = $1 and status = 'active'`, [req.params.token],
    )
    if (!rows[0]) return reply.code(404).send(fail('gift_not_found'))
    return toFrame(rows[0])
  })

  // The recipient names their frame: once, like any frame, it never changes after.
  app.post<{ Params: { token: string }; Body: UnwrapRequest }>('/gifts/:token/unwrap', {
    schema: {
      params: tokenParams,
      body: {
        type: 'object',
        required: ['name'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: NAME_MAX },
          note: { type: 'string', maxLength: NOTE_MAX },
          photoKey: photoKeySchema,
          captchaToken: captchaSchema,
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body
    const name = b.name.trim()
    const note = (b.note ?? '').trim()
    if (!name) return reply.code(422).send(fail('name_required'))
    if (containsLink(name) || containsLink(note)) return reply.code(422).send(fail('links_not_allowed'))
    if (!(await photoExists(db, b.photoKey))) return reply.code(422).send(fail('unknown_photo'))
    if (!(await captcha.verify(b.captchaToken, req.ip))) return reply.code(403).send(fail('captcha_failed'))
    const owner = await ownerOf(db, req)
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
      if (e.code === 'P0001' && e.message === 'gift_unwrapped') return reply.code(409).send(fail('gift_unwrapped'))
      if (e.code === 'P0001' && e.message === 'gift_not_found') return reply.code(404).send(fail('gift_not_found'))
      throw err
    }
    stories.kick()
    const { rows } = await db.query<FrameRow>(`select ${FRAME_COLUMNS} from frames where id = $1`, [id])
    return { ...toFrame(rows[0]!), storyUrl: `${config.publicUrl}/frames/${id}/story.jpg` } satisfies ApiFrameCard
  })
}
