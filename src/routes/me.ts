// The visitor's own things: their frames and gifts by owner key, their country.
// Their profile is in profiles.ts, naming a community in communities.ts.
import type { FastifyInstance } from 'fastify'
import type { RouteDeps } from '../app.ts'
import type { CountryAnswer, MyFramesAnswer, MyGroup } from '../domain/api.ts'
import type { ZoneId } from '../domain/wall.ts'
import { countryOf } from '../geo.ts'
import { fail } from '../http/errors.ts'
import { FRAME_COLUMNS, frameView, photoUrl, type FrameRow } from '../http/frames.ts'
import { ownerOf } from '../http/owner.ts'

export async function meRoutes(app: FastifyInstance, { config, db, photoBase }: RouteDeps) {
  const toFrame = frameView(photoBase)
  const link = (key: string | null) => (key ? photoUrl(photoBase, key) : null)

  /** The groups round other people's frames that this owner's frames settled in, named or not yet. */
  async function groupsOf(owner: string): Promise<MyGroup[]> {
    const { rows } = await db.query<{
      root: string; frame_ids: string[]; members: number; handle: string | null
      id: string | null; name: string | null; description: string | null; photo_key: string | null
    }>(
      `select g.root, g.frame_ids, 1 + group_size(g.root) as members, p.handle, c.id, c.name, c.description, c.photo_key
       from (select community_root as root, array_agg(id order by number) as frame_ids, min(number) as first
             from frames where owner_id = $1 and status = 'active' and community_root is not null
             group by community_root) g
       join frames h on h.id = g.root and h.status = 'active' and h.owner_id is distinct from $1
       left join communities c on c.head_frame = g.root
       left join profiles p on p.owner_id = h.owner_id
       order by g.first`, [owner],
    )
    if (!rows.length) return []
    const { rows: heads } = await db.query<FrameRow>(`select ${FRAME_COLUMNS} from frames where id = any($1)`, [rows.map((r) => r.root)])
    const headOf = new Map(heads.map((h) => [h.id, h]))
    return rows.map((r) => {
      const head = headOf.get(r.root)!
      return {
        id: r.id ? Number(r.id) : null, name: r.name, description: r.description ?? '',
        photoUrl: link(r.photo_key ?? head.photo_key), members: r.members,
        head: toFrame(head), headHandle: r.handle, frameIds: r.frame_ids.map(Number),
      }
    })
  }

  // The visitor's own country, so the site can offer "Your country" in the
  // country search. Worked out per request; nothing is stored.
  app.get('/me/country', async (req, reply) => {
    reply.header('cache-control', 'private, max-age=3600')
    return { country: await countryOf(req.headers, req.ip) } satisfies CountryAnswer
  })

  // The visitor's own frames and the gifts they gave that are still wrapped,
  // by owner key. An opened gift is the recipient's: it leaves the giver's
  // list, and the giver never sees the recipient's frame through it (only its
  // zone and the day it was opened).
  app.get('/me/frames', async (req, reply) => {
    reply.header('cache-control', 'private, no-store')
    const owner = await ownerOf(db, req)
    if (!owner) return reply.code(401).send(fail('owner_key_required'))
    const { rows } = await db.query<FrameRow & {
      gifted_by: string | null; owner_id: string | null; gift_token: string | null; community_root: string | null; members: number
    }>(
      // members: the frame's group (people who settled round it), the frame not counted.
      `select ${FRAME_COLUMNS}, owner_id, gifted_by, gift_token, community_root,
              case when community_root is null then group_size(id) else 0 end as members
       from frames
       where status = 'active' and (owner_id = $1 or (gifted_by = $1 and gift_state = 'wrapped'))
       order by number`, [owner],
    )
    const { rows: opened } = await db.query<{ zone: ZoneId; unwrapped_at: Date }>(
      `select zone, unwrapped_at from frames
       where gifted_by = $1 and gift_state = 'unwrapped' and status = 'active' and unwrapped_at is not null
       order by unwrapped_at desc`, [owner],
    )
    const { rows: heads } = await db.query<{
      id: string; head_frame: string; name: string; description: string; photo_key: string | null; head_photo: string | null; members: number
    }>(
      `select c.id, c.head_frame, c.name, c.description, c.photo_key, f.photo_key as head_photo, 1 + group_size(c.head_frame) as members
       from communities c
       join frames f on f.id = c.head_frame where f.owner_id = $1 and f.status = 'active' order by c.id`, [owner],
    )
    return {
      // A frame in someone else's group can't head one: inGroup.
      frames: rows.filter((r) => r.owner_id === owner).map((r) => ({
        ...toFrame(r), members: r.members, inGroup: r.community_root !== null,
      })),
      gifts: rows.filter((r) => r.gifted_by === owner && r.gift_state === 'wrapped').map((r) => ({
        ...toFrame(r),
        giftToken: r.gift_token,
      })),
      opened: opened.map((g) => ({ zone: g.zone, openedAt: g.unwrapped_at.toISOString() })),
      communities: heads.map((c) => ({
        id: Number(c.id), headFrameId: Number(c.head_frame), name: c.name, description: c.description,
        photoUrl: link(c.photo_key ?? c.head_photo), ownPhoto: c.photo_key !== null, members: c.members,
      })),
      groups: await groupsOf(owner),
    } satisfies MyFramesAnswer
  })
}
