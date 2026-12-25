// Public profiles: one per owner key, made by the database the moment the key's
// first frame goes live (migration 017). A handle, a name, a bio, a picture and
// every live frame of the key. Always public; gifts given are never on it.
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import type { ApiProfile, FrameProfile, HandleAnswer, MyProfileAnswer, ProfileRequest } from '../domain/api.ts'
import { BIO_MAX, handleError, normalizeHandle, PROFILE_NAME_MAX } from '../domain/profile.ts'
import { containsLink } from '../domain/wall.ts'
import { fail } from '../http/errors.ts'
import { FRAME_COLUMNS, frameView, photoExists, photoUrl, type FrameRow } from '../http/frames.ts'
import { ownerOf } from '../http/owner.ts'
import { idParams, photoKeySchema } from '../http/schemas.ts'

interface ProfileRow {
  owner_id: string; handle: string; name: string; bio: string
  photo_frame: string | null; photo_key: string | null; created_at: Date
}
const PROFILE_COLUMNS = 'owner_id, handle, name, bio, photo_frame, photo_key, created_at'

const handleParams = { type: 'object', properties: { handle: { type: 'string', pattern: '^@?[A-Za-z0-9_]{1,40}$' } } }

export async function profileRoutes(app: FastifyInstance, { db, photoBase }: RouteDeps) {
  const toFrame = frameView(photoBase)

  /** What a profile page shows: every live frame of the key, oldest first. */
  async function profileView(p: ProfileRow): Promise<ApiProfile> {
    const { rows: frames } = await db.query<FrameRow & { beat_at: Date | null }>(
      `select ${FRAME_COLUMNS}, coalesce(unwrapped_at, paid_at) as beat_at from frames
       where status = 'active' and owner_id = $1
       order by beat_at, number`,
      [p.owner_id],
    )
    // The picture: its own photo, else the chosen frame's, else the first frame's that has one.
    const face = frames.find((f) => f.id === p.photo_frame && f.photo_key) ?? frames.find((f) => f.photo_key)
    const picture = p.photo_key ?? face?.photo_key ?? null
    return {
      handle: p.handle,
      name: p.name,
      bio: p.bio,
      photoUrl: picture ? photoUrl(photoBase, picture) : null,
      createdAt: p.created_at.toISOString(),
      // beatAt: when the frame became the owner's (paid, or unwrapped for a gift).
      frames: frames.map((r) => ({ ...toFrame(r), beatAt: r.beat_at ? r.beat_at.toISOString() : null })),
    }
  }

  async function mine(p: ProfileRow): Promise<MyProfileAnswer> {
    return {
      profile: await profileView(p),
      photoFrameId: p.photo_frame ? Number(p.photo_frame) : null,
      ownPhoto: p.photo_key !== null,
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

  // The profile a frame's card links to: its owner's.
  app.get<{ Params: { id: number } }>('/frames/:id/profile', { schema: { params: idParams } }, async (req, reply) => {
    const { rows } = await db.query<{ handle: string; name: string; frames: string }>(
      `select p.handle, p.name,
              (select count(*) from frames o where o.owner_id = p.owner_id and o.status = 'active') as frames
       from frames f join profiles p on p.owner_id = f.owner_id
       where f.id = $1 and f.status = 'active'`,
      [req.params.id],
    )
    reply.header('cache-control', 'public, max-age=15')
    if (!rows[0]) return reply.code(404).send(fail('no_profile'))
    const r = rows[0]
    return { handle: r.handle, name: r.name, frames: Number(r.frames) } satisfies FrameProfile
  })

  // The owner's own profile, with what the form needs: where its picture comes from.
  app.get('/me/profile', async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(db, req)
    if (!owner) return reply.code(401).send(fail('owner_key_required'))
    const { rows } = await db.query<ProfileRow>(`select ${PROFILE_COLUMNS} from profiles where owner_id = $1`, [owner])
    return rows[0] ? mine(rows[0]) : ({ profile: null } satisfies MyProfileAnswer)
  })

  // Change the owner's profile. Name and bio follow the note's rules: no links.
  // The picture: photoKey (an uploaded photo), photoFrameId (one of the key's
  // frames; null: the first frame's) or neither (it stays as it is).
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
          photoKey: { type: ['string', 'null'], pattern: photoKeySchema.pattern },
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

    // Only the key's own live frames can be its picture.
    const { rows: own } = await db.query<{ id: string }>(
      `select id from frames where owner_id = $1 and status = 'active'`, [owner],
    )
    if (!own.length) return reply.code(422).send(fail('no_frames'))
    const photoKey = b.photoKey ?? null
    if (photoKey && !(await photoExists(db, photoKey))) return reply.code(422).send(fail('unknown_photo'))
    const keep = b.photoKey === undefined && b.photoFrameId === undefined
    const ownIds = new Set(own.map((r) => Number(r.id)))
    const photoFrame = !photoKey && b.photoFrameId && ownIds.has(b.photoFrameId) ? b.photoFrameId : null

    let row: ProfileRow
    try {
      const { rows } = await db.query<ProfileRow>(
        `insert into profiles (owner_id, handle, name, bio, photo_frame, photo_key)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (owner_id) do update
           set handle = excluded.handle, name = excluded.name, bio = excluded.bio,
               photo_frame = case when $7 then profiles.photo_frame else excluded.photo_frame end,
               photo_key = case when $7 then profiles.photo_key else excluded.photo_key end,
               updated_at = now()
         returning ${PROFILE_COLUMNS}`,
        [owner, handle, name, bio, photoFrame, photoKey, keep],
      )
      row = rows[0]!
    } catch (err) {
      const e = err as { code?: string; constraint?: string }
      if (e.code === '23505' && e.constraint === 'profiles_handle_key') return reply.code(409).send(fail('handle_taken'))
      throw err
    }
    return mine(row)
  })
}
