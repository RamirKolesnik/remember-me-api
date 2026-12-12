// Public profiles (opt-in): a handle, a name, a bio and the frames the owner
// chose to show. Without one, nothing ties an owner's frames together.
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import type { ApiProfile, FrameProfile, HandleAnswer, MyProfileAnswer, ProfileRequest } from '../domain/api.ts'
import { BIO_MAX, handleError, normalizeHandle, PROFILE_NAME_MAX } from '../domain/profile.ts'
import { containsLink } from '../domain/wall.ts'
import { fail } from '../http/errors.ts'
import { FRAME_COLUMNS, frameView, photoUrl, type FrameRow } from '../http/frames.ts'
import { ownerOf } from '../http/owner.ts'
import { idParams } from '../http/schemas.ts'

interface ProfileRow {
  owner_id: string; handle: string; name: string; bio: string
  photo_frame: string | null; hidden: string[]; created_at: Date
}
const PROFILE_COLUMNS = 'owner_id, handle, name, bio, photo_frame, hidden, created_at'

const handleParams = { type: 'object', properties: { handle: { type: 'string', pattern: '^@?[A-Za-z0-9_]{1,40}$' } } }

export async function profileRoutes(app: FastifyInstance, { config, db }: RouteDeps) {
  const toFrame = frameView(config.publicUrl)

  /** What a profile page shows. Gifts given are days only: never which frame they became. */
  async function profileView(p: ProfileRow): Promise<ApiProfile> {
    const { rows: frames } = await db.query<FrameRow & { beat_at: Date | null }>(
      `select ${FRAME_COLUMNS}, coalesce(unwrapped_at, paid_at) as beat_at from frames
       where status = 'active' and owner_id = $1 and not (id = any($2::bigint[]))
       order by beat_at, number`,
      [p.owner_id, p.hidden],
    )
    const { rows: gifts } = await db.query<{ day: string }>(
      `select to_char(paid_at at time zone 'UTC', 'YYYY-MM-DD') as day from frames
       where gifted_by = $1 and status = 'active' and paid_at is not null order by paid_at`,
      [p.owner_id],
    )
    const face = frames.find((f) => f.id === p.photo_frame && f.photo_key)
      ?? [...frames].reverse().find((f) => f.photo_key)
    return {
      handle: p.handle,
      name: p.name,
      bio: p.bio,
      photoUrl: face?.photo_key ? photoUrl(config.publicUrl, face.photo_key) : null,
      createdAt: p.created_at.toISOString(),
      // Oldest first. beatAt: when the frame became the owner's (paid, or unwrapped for a gift).
      frames: frames.map((r) => ({ ...toFrame(r), beatAt: r.beat_at ? r.beat_at.toISOString() : null })),
      giftsGiven: gifts.map((g) => g.day),
    }
  }

  app.get<{ Params: { handle: string } }>('/profiles/:handle', { schema: { params: handleParams } }, async (req, reply) => {
    const { rows } = await db.query<ProfileRow>(
      `select ${PROFILE_COLUMNS} from profiles where handle = $1`, [normalizeHandle(req.params.handle)],
    )
    if (!rows[0]) return reply.code(404).send(fail('profile_not_found'))
    reply.header('cache-control', 'public, max-age=15')
    return profileView(rows[0])
  })

  // Is this handle free? For the profile form, as the owner types.
  app.get<{ Params: { handle: string } }>('/handles/:handle', { schema: { params: handleParams } }, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    const handle = normalizeHandle(req.params.handle)
    const error = handleError(handle)
    if (error) return { handle, available: false, error } satisfies HandleAnswer
    const owner = await ownerOf(db, req)
    const { rows } = await db.query<{ owner_id: string }>('select owner_id from profiles where handle = $1', [handle])
    // Your own handle is "available" to you.
    const available = !rows[0] || rows[0].owner_id === owner
    return (available ? { handle, available } : { handle, available, error: 'handle_taken' }) satisfies HandleAnswer
  })

  // The profile a frame's card links to, if its owner has one and shows this frame.
  app.get<{ Params: { id: number } }>('/frames/:id/profile', { schema: { params: idParams } }, async (req, reply) => {
    const { rows } = await db.query<{ handle: string; name: string; frames: string; gifts: string }>(
      `select p.handle, p.name,
              (select count(*) from frames o
               where o.owner_id = p.owner_id and o.status = 'active' and not (o.id = any(p.hidden))) as frames,
              (select count(*) from frames g where g.gifted_by = p.owner_id and g.status = 'active') as gifts
       from frames f join profiles p on p.owner_id = f.owner_id
       where f.id = $1 and f.status = 'active' and not (f.id = any(p.hidden))`,
      [req.params.id],
    )
    reply.header('cache-control', 'public, max-age=15')
    if (!rows[0]) return reply.code(404).send(fail('no_profile'))
    const r = rows[0]
    return { handle: r.handle, name: r.name, frames: Number(r.frames), giftsGiven: Number(r.gifts) } satisfies FrameProfile
  })

  // The owner's own profile, with what the form needs: hidden frames and the picture's frame.
  app.get('/me/profile', async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(db, req)
    if (!owner) return reply.code(401).send(fail('owner_key_required'))
    const { rows } = await db.query<ProfileRow>(`select ${PROFILE_COLUMNS} from profiles where owner_id = $1`, [owner])
    const p = rows[0]
    if (!p) return { profile: null } satisfies MyProfileAnswer
    return {
      profile: await profileView(p),
      photoFrameId: p.photo_frame ? Number(p.photo_frame) : null,
      hiddenFrameIds: p.hidden.map(Number),
    } satisfies MyProfileAnswer
  })

  // Create or change the owner's profile. Name and bio follow the note's rules: no links.
  app.put<{ Body: ProfileRequest }>('/me/profile', {
    schema: {
      body: {
        type: 'object',
        required: ['handle', 'name'],
        additionalProperties: false,
        properties: {
          handle: { type: 'string', maxLength: 40 },
          name: { type: 'string', maxLength: PROFILE_NAME_MAX },
          bio: { type: 'string', maxLength: BIO_MAX },
          photoFrameId: { type: ['integer', 'null'], minimum: 1 },
          hiddenFrameIds: { type: 'array', maxItems: 1000, items: { type: 'integer', minimum: 1 } },
        },
      },
    },
  }, async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(db, req)
    if (!owner) return reply.code(401).send(fail('owner_key_required'))
    const b = req.body
    const handle = normalizeHandle(b.handle)
    const handleErr = handleError(handle)
    if (handleErr) return reply.code(422).send(fail(handleErr))
    const name = b.name.trim()
    const bio = (b.bio ?? '').trim()
    if (!name) return reply.code(422).send(fail('name_required'))
    if (containsLink(name) || containsLink(bio)) return reply.code(422).send(fail('links_not_allowed'))

    // Only the owner's own live frames can be hidden or be the picture.
    const { rows: own } = await db.query<{ id: string }>(
      `select id from frames where owner_id = $1 and status = 'active'`, [owner],
    )
    if (!own.length) return reply.code(422).send(fail('no_frames'))
    const ownIds = new Set(own.map((r) => Number(r.id)))
    const hidden = [...new Set(b.hiddenFrameIds ?? [])].filter((id) => ownIds.has(id))
    if (hidden.length >= ownIds.size) return reply.code(422).send(fail('no_frames_shown'))
    const photo = b.photoFrameId && ownIds.has(b.photoFrameId) && !hidden.includes(b.photoFrameId) ? b.photoFrameId : null

    let row: ProfileRow
    try {
      const { rows } = await db.query<ProfileRow>(
        `insert into profiles (owner_id, handle, name, bio, photo_frame, hidden)
         values ($1, $2, $3, $4, $5, $6::bigint[])
         on conflict (owner_id) do update
           set handle = excluded.handle, name = excluded.name, bio = excluded.bio,
               photo_frame = excluded.photo_frame, hidden = excluded.hidden, updated_at = now()
         returning ${PROFILE_COLUMNS}`,
        [owner, handle, name, bio, photo, hidden],
      )
      row = rows[0]!
    } catch (err) {
      const e = err as { code?: string; constraint?: string }
      if (e.code === '23505' && e.constraint === 'profiles_handle_key') return reply.code(409).send(fail('handle_taken'))
      throw err
    }
    return {
      profile: await profileView(row),
      photoFrameId: row.photo_frame ? Number(row.photo_frame) : null,
      hiddenFrameIds: row.hidden.map(Number),
    } satisfies MyProfileAnswer
  })

  // Take the profile down. The frames stay on the wall, anonymous again.
  app.delete('/me/profile', async (req, reply) => {
    const owner = await ownerOf(db, req)
    if (!owner) return reply.code(401).send(fail('owner_key_required'))
    await db.query('delete from profiles where owner_id = $1', [owner])
    return reply.code(204).send()
  })
}
