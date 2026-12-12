// Object storage for photos and story cards: an S3-compatible bucket (Cloudflare
// R2) that browsers read through its public address (CDN). Without one
// (STORAGE empty) the bytes stay in Postgres and the API serves them itself.
import { randomBytes } from 'node:crypto'
import { AwsClient } from 'aws4fetch'

export interface StorageConfig {
  /** S3 API address, e.g. https://<account>.r2.cloudflarestorage.com */
  endpoint: string
  bucket: string
  /** "auto" for R2. */
  region: string
  accessKeyId: string
  secretAccessKey: string
  /** Where browsers read the bucket (r2.dev or a custom domain), without a trailing slash. */
  publicUrl: string
}

export interface ObjectStore {
  /** Where browsers fetch the object: the bucket's public address. */
  url(key: string): string
  put(key: string, data: Buffer, opts: { mime: string; cacheControl: string }): Promise<void>
  /** The object's bytes, or null if there is none. */
  get(key: string): Promise<Buffer | null>
}

/** Objects are never rewritten under one name (photo keys are random, a card gets a new name each time it is drawn), so caches keep them for good. */
export const OBJECT_CACHE = 'public, max-age=31536000, immutable'

export const photoObject = (photoKey: string): string => `photos/${photoKey}`

/** A new name each time a card is drawn (cards are drawn again when a frame moves), so caches never serve an old one. */
export const newStoryObject = (frameId: number): string => `stories/${frameId}-${randomBytes(9).toString('base64url')}.jpg`

/** null: no object storage, bytes stay in Postgres. */
export function createObjectStore(c: StorageConfig | null): ObjectStore | null {
  if (!c) return null
  const aws = new AwsClient({ accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, service: 's3', region: c.region })
  // Path-style addresses: R2 and MinIO take them, and no DNS per bucket is needed.
  const api = (key: string) => `${c.endpoint}/${c.bucket}/${key}`
  return {
    url: (key) => `${c.publicUrl}/${key}`,
    async put(key, data, { mime, cacheControl }) {
      const res = await aws.fetch(api(key), {
        method: 'PUT',
        body: new Uint8Array(data),
        headers: { 'content-type': mime, 'cache-control': cacheControl },
      })
      if (!res.ok) throw new Error(`storage put ${key}: ${res.status} ${await res.text()}`)
    },
    async get(key) {
      const res = await aws.fetch(api(key))
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`storage get ${key}: ${res.status} ${await res.text()}`)
      return Buffer.from(await res.arrayBuffer())
    },
  }
}
