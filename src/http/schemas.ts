// JSON schemas shared by several routes.
import { FRAME_SIZE, WALL_SIZE } from '../domain/wall.ts'

export const idParams = { type: 'object', properties: { id: { type: 'integer', minimum: 1 } } }

/** One cell coordinate on the wall. */
export const cellSchema = { type: 'integer', minimum: 0, maximum: WALL_SIZE - 1 }

// Every frame on sale is 1x1. `size` is still accepted, but only as 1.
export const sizeSchema = { type: 'integer', enum: [FRAME_SIZE] }

export const photoKeySchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{8,40}$' }

export const captchaSchema = { type: 'string', maxLength: 4096 }
