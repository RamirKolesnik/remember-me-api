// A frame's swatch: its colour while the photo loads, or when there is none,
// and all the wall shows of it far out. "Pale flush" by zone (owner,
// 13.12.2026): one flat tone per zone, lighter towards the heart, so the
// zones read as rings and the wall as a glow, not grain. Each frame is a
// little lighter or darker (by its id) so neighbours stay apart.

import { zoneOfCell, type FrameSize } from './wall.ts'

/** [fill, ink for the initials] by zone id. */
export const ZONE_SWATCHES: Readonly<Record<number, readonly [string, string]>> = {
  1: ['#EDB3AA', '#5E1F28'],
  2: ['#D58E8C', '#4A1620'],
  3: ['#A9606A', '#2B0A12'],
  4: ['#6B2A35', '#F2D6D3'],
}

/** Lightness steps a frame may take: ±4% in 1% steps. */
const STEPS = [-0.04, -0.03, -0.02, -0.01, 0, 0.01, 0.02, 0.03, 0.04]

const shade = (hex: string, k: number) =>
  '#' + [1, 3, 5].map((i) => {
    const v = Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 + k))
    return Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')
  }).join('').toUpperCase()

/** Every swatch there is, by zone, then by step. */
const TABLE: Record<number, (readonly [string, string])[]> = {}
for (const [zone, [fill, ink]] of Object.entries(ZONE_SWATCHES)) {
  TABLE[Number(zone)] = STEPS.map((k) => [shade(fill, k), ink] as const)
}

/** The step a frame takes, scattered by id (Knuth's multiplicative hash). */
const stepOf = (id: number) => (Math.imul(id, 2654435761) >>> 0) % STEPS.length

/** The swatch of a frame: its zone by its middle cell, its step by its id. */
export function swatchOf(id: number, x: number, y: number, size: FrameSize | number = 1): readonly [string, string] {
  const half = Math.floor((size - 1) / 2)
  const zone = zoneOfCell(x + half, y + half).id
  return (TABLE[zone] ?? TABLE[4]!)[stepOf(id)]!
}

/** The plain swatch of each zone, inner to outer (demo pictures, previews). */
export const PLAIN_SWATCHES: readonly (readonly [string, string])[] = [1, 2, 3, 4].map((z) => ZONE_SWATCHES[z]!)
