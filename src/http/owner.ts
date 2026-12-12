import { createHash } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type pg from 'pg'

/** Owner keys are random UUIDs (v4) made by the site and sent in this header. */
export const OWNER_HEADER = 'x-owner-key'
const OWNER_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The owner behind the request's key, made on first use; null without a valid key. */
export async function ownerOf(db: pg.Pool, req: FastifyRequest): Promise<string | null> {
  const raw = req.headers[OWNER_HEADER]
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (!OWNER_KEY.test(key)) return null
  const hash = createHash('sha256').update(key).digest()
  const { rows } = await db.query<{ id: string }>('select owner_of($1) as id', [hash])
  return rows[0]?.id ?? null
}
