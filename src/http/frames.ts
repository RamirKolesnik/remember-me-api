import type pg from 'pg'
import type { ApiFrame } from '../domain/api.ts'

export interface FrameRow {
  id: string
  number: number | null
  x: number
  y: number
  size: number
  zone: number
  name: string
  note: string
  photo_key: string | null
  country: string | null
  paid_at: Date | null
  gift_state: 'wrapped' | 'unwrapped' | null
  community: string | null
}

// community: the named community the frame belongs to, as a member or as its head.
export const FRAME_COLUMNS = `id, number, x, y, size, zone, name, note, photo_key, country, paid_at, gift_state,
  (select c.id from communities c where c.head_frame = coalesce(frames.community_root, frames.id)) as community`

export const photoUrl = (publicUrl: string, key: string): string => `${publicUrl}/photos/${key}`

/** Turns frame rows into what the API answers, with photo links on `publicUrl`. */
export function frameView(publicUrl: string) {
  return (r: FrameRow): ApiFrame => ({
    id: Number(r.id), number: r.number, x: r.x, y: r.y, size: r.size, zone: r.zone,
    name: r.name, note: r.note,
    photoUrl: r.photo_key ? photoUrl(publicUrl, r.photo_key) : null,
    country: r.country,
    placedAt: r.paid_at ? r.paid_at.toISOString() : null,
    // 'wrapped': a gift box on the wall, no name or photo yet.
    gift: r.gift_state,
    community: r.community ? Number(r.community) : null,
  })
}

/** A photo key the buyer sent is one we stored (no key at all is fine too). */
export async function photoExists(db: pg.Pool, key: string | undefined): Promise<boolean> {
  if (!key) return true
  const { rowCount } = await db.query('select 1 from photos where id = $1', [key])
  return !!rowCount
}
