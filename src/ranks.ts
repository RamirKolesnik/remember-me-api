// The buyers' ranking: every owner key that bought a frame for itself, by the
// points of its frames' zones (ZONE_POINTS, pointsOf and byPoints in
// domain/wall.ts). Gifts count for nobody (not the giver, not whoever opened
// them), hidden frames and the heart don't count either. Worked out on demand
// and shared a few seconds: nothing about points is stored.
import type pg from 'pg'
import type { BuyerRow, BuyersTop, MyRankAnswer } from './domain/api.ts'
import { byPoints, NOTHING_SOLD, pointsOf, type ZoneId } from './domain/wall.ts'
import { cached } from './http/cache.ts'
import { photoUrl } from './http/frames.ts'

const BOARD_TTL_MS = 15_000

/** A buyer's place, before their profile is read. */
interface Standing {
  owner: string
  place: number
  points: number
  reachedAt: number
  zones: Record<ZoneId, number>
}

export function ranks(db: pg.Pool, photoBase: string) {
  // Every buyer, best first. Only ids and numbers: profiles are read for the
  // few that are shown.
  const board = cached(BOARD_TTL_MS, async () => {
    const { rows } = await db.query<{ owner_id: string; zone: ZoneId; n: string; last: Date | null }>(
      `select f.owner_id, f.zone, count(*) as n, max(f.paid_at) as last
       from frames f join profiles p on p.owner_id = f.owner_id
       where f.status = 'active' and f.gift_state is null and f.zone between 1 and 4
       group by f.owner_id, f.zone
       order by f.owner_id`,
    )
    const by = new Map<string, Standing>()
    for (const r of rows) {
      let s = by.get(r.owner_id)
      if (!s) by.set(r.owner_id, s = { owner: r.owner_id, place: 0, points: 0, reachedAt: 0, zones: { ...NOTHING_SOLD } })
      s.zones[r.zone] = Number(r.n)
      s.reachedAt = Math.max(s.reachedAt, r.last?.getTime() ?? 0)
    }
    const list = [...by.values()]
    for (const s of list) s.points = pointsOf(s.zones)
    list.sort(byPoints)
    list.forEach((s, i) => { s.place = i + 1 })
    return { list, by }
  })

  /** The standings with their public profiles. The picture: as on the profile (routes/profiles.ts). */
  async function withProfiles(list: readonly Standing[]): Promise<BuyerRow[]> {
    if (!list.length) return []
    const { rows } = await db.query<{ owner_id: string; handle: string; name: string; photo: string | null }>(
      `select p.owner_id, p.handle, p.name, coalesce(p.photo_key, chosen.photo_key, oldest.photo_key) as photo
       from profiles p
       left join frames chosen on chosen.id = p.photo_frame and chosen.owner_id = p.owner_id and chosen.status = 'active'
       left join lateral (
         select f.photo_key from frames f
         where f.owner_id = p.owner_id and f.status = 'active' and f.photo_key is not null
         order by coalesce(f.unwrapped_at, f.paid_at), f.number limit 1
       ) oldest on true
       where p.owner_id = any($1::bigint[])`,
      [list.map((s) => s.owner)],
    )
    const of = new Map(rows.map((r) => [r.owner_id, r]))
    return list.flatMap((s) => {
      const p = of.get(s.owner)
      return p ? [{
        place: s.place, handle: p.handle, name: p.name, photoUrl: p.photo ? photoUrl(photoBase, p.photo) : null,
        points: s.points, zones: s.zones,
      }] : []
    })
  }

  const buyers = cached(BOARD_TTL_MS, async (limit: number): Promise<BuyersTop> => {
    const { list } = await board()
    return { total: list.length, buyers: await withProfiles(list.slice(0, limit)) }
  })

  async function rankOf(owner: string): Promise<MyRankAnswer> {
    const { list, by } = await board()
    const s = by.get(owner)
    return { rank: s ? (await withProfiles([s]))[0] ?? null : null, of: list.length }
  }

  return { buyers, rankOf }
}
