// Communities: patches of frames grown round one frame, its head, and named
// by the head's owner once more than 8 people settled round it (see
// domain/community.ts and migration 014). Few rows: sizes are counted on demand.
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import { canFound, COMMUNITY_ABOUT_MAX, COMMUNITY_NAME_MAX, communityTextError, tidyName } from '../domain/community.ts'
import { cached } from '../http/cache.ts'
import { FRAME_COLUMNS, frameView, photoUrl, type FrameRow } from '../http/frames.ts'
import { ownerOf } from '../http/owner.ts'
import { idParams } from '../http/schemas.ts'

const TOP_TTL_MS = 15_000

interface CommunityRow {
  id: string; name: string; description: string; created_at: Date; head_frame: string
  head_number: number | null; head_name: string; head_photo: string | null
  members: number; place: string; total: string
}
const COMMUNITY_TABLE = `
  select t.*, rank() over (order by t.members desc) as place, count(*) over () as total from (
    select c.id, c.name, c.description, c.created_at, c.head_frame,
           h.number as head_number, h.name as head_name, h.photo_key as head_photo,
           1 + group_size(c.head_frame) as members
    from communities c join frames h on h.id = c.head_frame and h.status = 'active'
  ) t`

interface CommunityBody { frameId: number; name: string; description?: string }

export async function communityRoutes(app: FastifyInstance, { config, db }: RouteDeps) {
  const toFrame = frameView(config.publicUrl)

  /** The plate of a community: its text, size, place in the top and its head. */
  async function communityView(id: number | string) {
    const { rows } = await db.query<CommunityRow>(`select * from (${COMMUNITY_TABLE}) r where id = $1`, [id])
    const c = rows[0]
    if (!c) return null
    const { rows: head } = await db.query<FrameRow>(`select ${FRAME_COLUMNS} from frames where id = $1`, [c.head_frame])
    // The head's profile, if its owner has one that shows this frame.
    const { rows: prof } = await db.query<{ handle: string }>(
      `select p.handle from frames f join profiles p on p.owner_id = f.owner_id
       where f.id = $1 and not (f.id = any(p.hidden))`, [c.head_frame],
    )
    return {
      id: Number(c.id), name: c.name, description: c.description, createdAt: c.created_at,
      members: Number(c.members), place: Number(c.place), of: Number(c.total),
      head: toFrame(head[0]!), headHandle: prof[0]?.handle ?? null,
    }
  }

  // The top: most members first. Every open wall asks, so one answer is shared a little while.
  const top = cached(TOP_TTL_MS, (limit: number) =>
    db.query<CommunityRow>(`${COMMUNITY_TABLE} order by place, created_at, id limit $1`, [limit])
      .then(({ rows }) => ({
        total: rows[0] ? Number(rows[0].total) : 0,
        communities: rows.map((c) => ({
          id: Number(c.id), name: c.name, members: Number(c.members), place: Number(c.place),
          head: {
            id: Number(c.head_frame), number: c.head_number, name: c.head_name,
            photoUrl: c.head_photo ? photoUrl(config.publicUrl, c.head_photo) : null,
          },
        })),
      })))
  app.get<{ Querystring: { limit: number } }>('/communities', {
    schema: {
      querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 } } },
    },
  }, async (req, reply) => {
    const body = top(req.query.limit)
    reply.header('cache-control', 'public, max-age=15')
    return body
  })

  app.get<{ Params: { id: number } }>('/communities/:id', { schema: { params: idParams } }, async (req, reply) => {
    const view = await communityView(req.params.id)
    if (!view) return reply.code(404).send({ error: 'community_not_found' })
    reply.header('cache-control', 'public, max-age=15')
    return view
  })

  // Name a community, or rename it: only the head frame's owner, and naming
  // only once more than 8 people settled round it. Members can't head one.
  app.put<{ Body: CommunityBody }>('/me/communities', {
    schema: {
      body: {
        type: 'object',
        required: ['frameId', 'name'],
        additionalProperties: false,
        properties: {
          frameId: { type: 'integer', minimum: 1 },
          name: { type: 'string', maxLength: COMMUNITY_NAME_MAX * 2 },
          description: { type: 'string', maxLength: COMMUNITY_ABOUT_MAX * 2 },
        },
      },
    },
  }, async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(db, req)
    if (!owner) return reply.code(401).send({ error: 'owner_key_required' })
    const b = req.body
    const { rows: own } = await db.query<{ owner_id: string | null; community_root: string | null; status: string }>(
      'select owner_id, community_root, status from frames where id = $1', [b.frameId],
    )
    const f = own[0]
    if (!f || f.status !== 'active' || f.owner_id !== owner) return reply.code(403).send({ error: 'not_your_frame' })
    if (f.community_root) return reply.code(422).send({ error: 'in_a_community' })
    const name = tidyName(b.name)
    const about = (b.description ?? '').trim()
    const textError = communityTextError(name, about)
    if (textError) return reply.code(422).send({ error: textError })

    let id: string
    try {
      const { rows: named } = await db.query<{ id: string }>(
        `update communities set name = $2, description = $3, updated_at = now() where head_frame = $1 returning id`,
        [b.frameId, name, about],
      )
      if (named[0]) {
        id = named[0].id
      } else {
        const { rows: size } = await db.query<{ n: number }>('select group_size($1) as n', [b.frameId])
        const members = size[0]?.n ?? 0
        if (!canFound(members)) return reply.code(422).send({ error: 'too_few_members', members })
        const { rows } = await db.query<{ id: string }>(
          'insert into communities (head_frame, name, description) values ($1, $2, $3) returning id', [b.frameId, name, about],
        )
        id = rows[0]!.id
      }
    } catch (err) {
      const e = err as { code?: string; constraint?: string }
      if (e.code === '23505' && e.constraint === 'communities_name_key') return reply.code(409).send({ error: 'community_name_taken' })
      if (e.code === '23505' && e.constraint === 'communities_head_frame_key') return reply.code(409).send({ error: 'community_exists' })
      throw err
    }
    top.clear()
    return communityView(id)
  })
}
