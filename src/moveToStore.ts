// Moves photos and story cards that still sit in Postgres into the bucket, a
// few at a time: run on start when object storage is on. Each object is written
// before its bytes are dropped from the row, so stopping halfway loses nothing
// and the next start carries on.
import type pg from 'pg'
import { newStoryObject, OBJECT_CACHE, photoObject, type ObjectStore } from './adapters/storage.ts'

const BATCH = 20

export async function moveToStore(db: pg.Pool, store: ObjectStore): Promise<{ photos: number; stories: number }> {
  const moved = { photos: 0, stories: 0 }
  for (;;) {
    const { rows } = await db.query<{ id: string; mime: string; data: Buffer }>(
      'select id, mime, data from photos where data is not null limit $1', [BATCH],
    )
    if (!rows.length) break
    for (const r of rows) {
      await store.put(photoObject(r.id), r.data, { mime: r.mime, cacheControl: OBJECT_CACHE })
      await db.query('update photos set data = null where id = $1', [r.id])
      moved.photos++
    }
  }
  for (;;) {
    const { rows } = await db.query<{ frame_id: string; mime: string; data: Buffer }>(
      'select frame_id, mime, data from frame_stories where data is not null limit $1', [BATCH],
    )
    if (!rows.length) break
    for (const r of rows) {
      const key = newStoryObject(Number(r.frame_id))
      await store.put(key, r.data, { mime: r.mime, cacheControl: OBJECT_CACHE })
      await db.query('update frame_stories set data = null, object_key = $2 where frame_id = $1', [r.frame_id, key])
      moved.stories++
    }
  }
  return moved
}
