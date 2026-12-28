// Communities: patches of frames grown round one frame, its head, and named
// by the head's owner once more than 8 people settled round it (see
// domain/community.ts and migration 014). Few rows: sizes are counted on demand.
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import type { CommunityAnswer, CommunityRequest, NamedCommunity } from '../domain/api.ts'
import { canFound, COMMUNITY_ABOUT_MAX, COMMUNITY_NAME_MAX, communityTextError, tidyName } from '../domain/community.ts'
import { COMMUNITY_TABLE, type CommunityRow } from '../feeds.ts'
import { fail } from '../http/errors.ts'
import { FRAME_COLUMNS, frameView, photoExists, photoUrl, type FrameRow } from '../http/frames.ts'
import { ownerOf } from '../http/owner.ts'
import { idParams } from '../http/schemas.ts'

export async function communityRoutes(app: FastifyInstance, { config, db, photoBase, feeds }: RouteDeps) {
  const toFrame = frameView(photoBase)

  /** The plate of a community: its text, size, place in the top and its head. */
  async function communityView(id: number | string): Promise<CommunityAnswer | null> {
    const { rows } = await db.query<CommunityRow>(`select * from (${COMMUNITY_TABLE}) r where id = $1`, [id])
    const c = rows[0]
    if (!c) return null
    const { rows: head } = await db.query<FrameRow>(`select ${FRAME_COLUMNS} from frames where id = $1`, [c.head_frame])
    // The profile of the head's owner (every owner key with a frame has one).
    const { rows: prof } = await db.query<{ handle: string }>(
      `select p.handle from frames f join profiles p on p.owner_id = f.owner_id where f.id = $1`, [c.head_frame],
    )
    const picture = c.photo_key ?? c.head_photo
    return {
      id: Number(c.id), name: c.name, description: c.description, createdAt: c.created_at.toISOString(),
      photoUrl: picture ? photoUrl(photoBase, picture) : null, ownPhoto: c.photo_key !== null,
      members: Number(c.members), place: Number(c.place), of: Number(c.total),
      head: toFrame(head[0]!), headHandle: prof[0]?.handle ?? null,
    }
  }

  // The top: most members first. Every open wall asks, so one answer is shared a little while.
  // With q: the communities whose name has that text in it (the panel's search).
  const top = feeds.communityTop
  app.get<{ Querystring: { limit: number; q?: string } }>('/communities', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
          q: { type: 'string', maxLength: COMMUNITY_NAME_MAX * 2 },
        },
      },
    },
  }, async (req, reply) => {
    const { limit, q } = req.query
    const body = q?.trim() ? feeds.communitySearch(q, limit) : top(limit)
    reply.header('cache-control', 'public, max-age=15')
    return body
  })

  app.get<{ Params: { id: number } }>('/communities/:id', { schema: { params: idParams } }, async (req, reply) => {
    const view = await communityView(req.params.id)
    if (!view) return reply.code(404).send(fail('community_not_found'))
    reply.header('cache-control', 'public, max-age=15')
    return view
  })

  // Name a community, or rename it: only the head frame's owner, and naming
  // only once more than 8 people settled round it. Members can't head one.
  // Its picture stays as it is when photoKey is left out; null takes it off.
  app.put<{ Body: CommunityRequest }>('/me/communities', {
    schema: {
      body: {
        type: 'object',
        required: ['frameId', 'name'],
        additionalProperties: false,
        properties: {
          frameId: { type: 'integer', minimum: 1 },
          name: { type: 'string', maxLength: COMMUNITY_NAME_MAX * 2 },
          description: { type: 'string', maxLength: COMMUNITY_ABOUT_MAX * 2 },
          photoKey: { type: ['string', 'null'], maxLength: 64 },
        },
      },
    },
  }, async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(db, req)
    if (!owner) return reply.code(401).send(fail('owner_key_required'))
    const b = req.body
    const { rows: own } = await db.query<{ owner_id: string | null; community_root: string | null; status: string }>(
      'select owner_id, community_root, status from frames where id = $1', [b.frameId],
    )
    const f = own[0]
    if (!f || f.status !== 'active' || f.owner_id !== owner) return reply.code(403).send(fail('not_your_frame'))
    if (f.community_root) return reply.code(422).send(fail('in_a_community'))
    const name = tidyName(b.name)
    const about = (b.description ?? '').trim()
    const textError = communityTextError(name, about)
    if (textError) return reply.code(422).send(fail(textError))
    const photo = b.photoKey || null, keep = b.photoKey === undefined
    if (photo && !(await photoExists(db, photo))) return reply.code(422).send(fail('unknown_photo'))

    let id: string
    try {
      const { rows: named } = await db.query<{ id: string }>(
        `update communities set name = $2, description = $3, photo_key = case when $5 then photo_key else $4 end, updated_at = now()
         where head_frame = $1 returning id`,
        [b.frameId, name, about, photo, keep],
      )
      if (named[0]) {
        id = named[0].id
      } else {
        const { rows: size } = await db.query<{ n: number }>('select group_size($1) as n', [b.frameId])
        const members = size[0]?.n ?? 0
        if (!canFound(members)) return reply.code(422).send(fail('too_few_members', { members }))
        const { rows } = await db.query<{ id: string }>(
          'insert into communities (head_frame, name, description, photo_key) values ($1, $2, $3, $4) returning id',
          [b.frameId, name, about, photo],
        )
        id = rows[0]!.id
      }
    } catch (err) {
      const e = err as { code?: string; constraint?: string }
      if (e.code === '23505' && e.constraint === 'communities_name_key') return reply.code(409).send(fail('community_name_taken'))
      if (e.code === '23505' && e.constraint === 'communities_head_frame_key') return reply.code(409).send(fail('community_exists'))
      throw err
    }
    top.clear()
    feeds.allCommunities.clear()
    const view = await communityView(id)
    if (!view) return reply.code(404).send(fail('community_not_found'))
    const { rows: all } = await db.query<{ id: string }>(
      `select id from frames where (id = $1 or community_root = $1) and status = 'active' order by id <> $1, number`, [b.frameId],
    )
    return { ...view, frameIds: all.map((r) => Number(r.id)) } satisfies NamedCommunity
  })
}
