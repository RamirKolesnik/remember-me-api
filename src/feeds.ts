// What every open wall keeps asking for: prices and waves, the newest frames,
// gifts unwrapped since a moment, countries and the communities' top. Each
// answer (but the unwrapped gifts, which depend on the caller's moment) is
// shared a few seconds, so a crowd of open walls costs one query, not one each.
// Used by the single endpoints (/wall/pricing, /wall/recent, ...) and by
// /wall/live, which answers them all in one request.
import type pg from 'pg'
import type { CommunityTop, CommunityTopRow, CountryStats, FramesAnswer, PricingAnswer, UnwrappedAnswer } from './domain/api.ts'
import { searchCommunities } from './domain/community.ts'
import { rankCountries } from './domain/country.ts'
import { pricing } from './domain/wall.ts'
import { cached, type Cached } from './http/cache.ts'
import { FRAME_COLUMNS, frameView, photoUrl, type FrameRow } from './http/frames.ts'
import { wallNow, type WallNow } from './milestones.ts'

const PRICING_TTL_MS = 3_000
const RECENT_TTL_MS = 3_000
const COUNTRIES_TTL_MS = 30_000
const TOP_TTL_MS = 15_000
/** Unwrapped gifts: never further back than a day, a wall open that long reloads anyway. */
const UNWRAPPED_MAX_AGE_MS = 86_400_000

export interface CommunityRow {
  id: string; name: string; description: string; created_at: Date; head_frame: string
  head_number: number | null; head_name: string; head_photo: string | null
  /** The community's own picture; null: the head's photo stands for it. */
  photo_key: string | null
  members: number; place: string; total: string
}
/** Live communities with their size and place in the top. */
export const COMMUNITY_TABLE = `
  select t.*, rank() over (order by t.members desc) as place, count(*) over () as total from (
    select c.id, c.name, c.description, c.created_at, c.head_frame, c.photo_key,
           h.number as head_number, h.name as head_name, h.photo_key as head_photo,
           1 + group_size(c.head_frame) as members
    from communities c join frames h on h.id = c.head_frame and h.status = 'active'
  ) t`

export function feeds(db: pg.Pool, photoBase: string) {
  const toFrame = frameView(photoBase)

  /** Sales per zone and milestones: /wall/pricing and every /price. */
  const wall: Cached<void, WallNow> = cached(PRICING_TTL_MS, () => wallNow(db))

  // Where prices and waves stand. The site works the rest out with the same
  // rules (wall.ts): current price, next price, frames left at this price,
  // which waves are open and how close the next one is.
  async function pricingView(): Promise<PricingAnswer> {
    const { sold, milestones } = await wall()
    const p = pricing(sold)
    return {
      sold,
      zones: p.zones.map((z) => ({
        id: z.zone.id, open: z.open, sold: z.sold, capacity: z.zone.capacity, step: z.step,
        priceCents: z.priceCents, nextPriceCents: z.nextPriceCents, leftAtPrice: z.leftAtPrice,
      })),
      waves: p.waves,
      foundersLeft: p.foundersLeft,
      // For the tags: first wave, first in zone, last spot (see tagsOf in wall.ts).
      milestones,
    }
  }

  // "Just immortalized": the newest live frames, newest first. Hidden frames
  // are not active, so they drop out.
  const recent = cached(RECENT_TTL_MS, (limit: number) => db.query<FrameRow>(
    `select ${FRAME_COLUMNS} from frames
     where status = 'active' and number is not null
     order by number desc limit $1`,
    [limit],
  ).then(({ rows }): FramesAnswer => ({ frames: rows.map(toFrame) })))

  // Gifts unwrapped since a moment (ms since epoch), so a gift box turns into
  // its recipient's frame without a reload. Answers with the server's clock,
  // to pass back as the next `since`.
  async function unwrapped(since: number): Promise<UnwrappedAnswer> {
    const now = Date.now()
    const { rows } = await db.query<FrameRow>(
      `select ${FRAME_COLUMNS} from frames
       where gift_state = 'unwrapped' and status = 'active' and unwrapped_at > to_timestamp($1 / 1000.0)
       order by unwrapped_at limit 200`,
      [Math.max(since, now - UNWRAPPED_MAX_AGE_MS)],
    )
    return { now, frames: rows.map(toFrame) }
  }

  // Where buyers come from: live frames per country, most first.
  const countries = cached(COUNTRIES_TTL_MS, () => db.query<{ country: string | null; n: string }>(
    `select country, count(*) as n from frames where status = 'active' group by country`,
  ).then(({ rows }): CountryStats => rankCountries(rows.map((r) => ({ country: r.country, n: Number(r.n) })))))

  const link = (key: string | null) => (key ? photoUrl(photoBase, key) : null)
  const topRow = (c: CommunityRow): CommunityTopRow => ({
    id: Number(c.id), name: c.name, members: Number(c.members), place: Number(c.place),
    photoUrl: link(c.photo_key ?? c.head_photo),
    head: { id: Number(c.head_frame), number: c.head_number, name: c.head_name, photoUrl: link(c.head_photo) },
  })

  // The communities' top: most members first.
  const communityTop = cached(TOP_TTL_MS, (limit: number) =>
    db.query<CommunityRow>(`${COMMUNITY_TABLE} order by place, created_at, id limit $1`, [limit])
      .then(({ rows }): CommunityTop => ({
        total: rows[0] ? Number(rows[0].total) : 0,
        communities: rows.map(topRow),
      })))

  // Every community, ranked: what the search looks through. Few rows (the
  // top counts them all anyway); shared like the top.
  const allCommunities = cached(TOP_TTL_MS, () =>
    db.query<CommunityRow>(`${COMMUNITY_TABLE} order by place, created_at, id`).then(({ rows }) => rows.map(topRow)))

  /**
   * Communities whose name has the text in it, wherever they stand in the top
   * (each with its own place), by the rule the site uses too
   * (domain/community.ts searchCommunities: accents and case aside).
   */
  async function communitySearch(text: string, limit: number): Promise<CommunityTop> {
    if (!text.trim()) return communityTop(limit)
    const all = await allCommunities()
    return { total: all.length, communities: searchCommunities(all, text, limit) }
  }

  return { wall, pricing: pricingView, recent, unwrapped, countries, communityTop, communitySearch, allCommunities }
}

export type Feeds = ReturnType<typeof feeds>
