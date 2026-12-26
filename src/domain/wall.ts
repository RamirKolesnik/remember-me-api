// Rules of the wall. The backend keeps an identical copy and is the source of
// truth for prices; the frontend uses this module only to show them.

/** 1002x1002 cells: over a million frames (1,003,183) around the heart. */
export const WALL_SIZE = 1002

/**
 * The heart of the wall: an anatomical heart drawn in cells, one pixel per
 * cell, 25 cells wide and 35 tall, in the middle of the wall. One row per
 * line, one character per cell: '.' is not the heart, 'o' its dark outline,
 * '1' to '4' its reds from dark to light (see HEART_COLORS).
 * One buyer, sold in person rather than on the site, from HEART_PRICE_FROM.
 */
export const HEART_ART: readonly string[] = [
  '............ooo..........',
  '.........2ooo2oooo.......',
  '........4o2o2o3o2oo......',
  '....ooooo2o2o3ooo2o......',
  '...oo222oo3oo3o22o4......',
  '..oo2ooo2o322332o2oo.....',
  '..o2o4112o3444333o2o.....',
  '..o2o432o343222333o2ooo..',
  '..o2o422o432222233ooo2oo.',
  '..o2o42o24222oooooo44o2o.',
  '..o2o32o3222oo3344442o2o.',
  '..o2o22o3222o23443222o2o.',
  '..o2o22o3222o23221ooo2oo.',
  '.o3o2222122o2332oo2o2oo..',
  '.o3o242212o1333o1223o2o..',
  'o2o232221222233o22222o2o.',
  'o3o222221333311ooo222o2o.',
  'o3o22221234433322ooooo2o.',
  'o2o221122443344223333o2oo',
  'o2o1113243333444234432o2o',
  'o2o1233233333344233442o2o',
  'o2o1233323333332223342o2o',
  'o2o1233332333322322332o2o',
  'oo3o223332333323322232o2o',
  '.o3o222333133323323231o2o',
  '.oo2o22233333333323321o2o',
  '..o2o12223333333223321o2o',
  '..oo2o222233333223332o2oo',
  '...oo1o22222333223322o2o.',
  '....oo2o222222222322o2oo.',
  '.....oo2oo2222222222o2o..',
  '......oo22ooo2222222o2o..',
  '.......ooo222ooooooo2oo..',
  '.........oooo2222222oo...',
  '............ooooooooo....',
]

/** Colours of the heart's pixels, by their character in HEART_ART. */
export const HEART_COLORS: Readonly<Record<string, string>> = {
  o: '#3A0A12', 1: '#660F13', 2: '#9B2121', 3: '#CF312A', 4: '#E5604E',
}

/**
 * Where the heart sits: its box (cells x..x+w-1, y..y+h-1) and center. In the
 * database the heart is one frame at (x, y) whose size is the box's longer
 * side; its cells are only those of the drawing.
 */
export const HEART = { x: 488, y: 483, w: 25, h: 35, size: 35, cx: 488 + 25 / 2, cy: 483 + 35 / 2 } as const
export const HEART_PRICE_FROM = 10_000

// Around the heart: one ring of glow (not for sale, so the drawing always
// stands clear of the photos), then one ring of heart neighbours, the closest
// spots on sale. Worked out once from the drawing.
const AX = HEART.x - 2, AY = HEART.y - 2, AW = HEART.w + 4, AH = HEART.h + 4
/** 1: heart, 2: glow, 3: heart neighbour. */
const AREA = new Uint8Array(AW * AH)
const HEART_CELL_LIST: { x: number; y: number }[] = []
for (let j = 0; j < HEART.h; j++) {
  for (let i = 0; i < HEART.w; i++) {
    if (HEART_ART[j]![i] === '.') continue
    AREA[(j + 2) * AW + i + 2] = 1
    HEART_CELL_LIST.push({ x: HEART.x + i, y: HEART.y + j })
  }
}
for (const [inner, ring] of [[1, 2], [2, 3]] as const) {
  for (let k = 0; k < AREA.length; k++) {
    if (AREA[k] !== inner) continue
    const i = k % AW, j = Math.floor(k / AW)
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const n = (j + dj) * AW + i + di
        if (AREA[n] === 0) AREA[n] = ring
      }
    }
  }
}
const areaAt = (x: number, y: number): number =>
  x < AX || y < AY || x >= AX + AW || y >= AY + AH ? 0 : AREA[(y - AY) * AW + x - AX]!
const countArea = (v: number) => AREA.reduce((n, a) => n + (a === v ? 1 : 0), 0)

/** Cells of the drawing: what the heart's owner holds. */
export const HEART_CELLS = HEART_CELL_LIST.length
/** Cells of the glow around it: never on sale. */
export const HEART_GLOW_CELLS = countArea(2)
export const NOTE_MAX = 280
export const NAME_MAX = 40
/** One cell at 100% zoom. Every frame on sale is a single cell. */
export const CELL_PX = 80

/** Frames on sale are always 1x1; only the heart is bigger. */
export type FrameSize = 1
export const FRAME_SIZE: FrameSize = 1

export type ZoneId = 1 | 2 | 3 | 4

export interface Zone {
  id: ZoneId
  min: number
  max: number
  /** The wave that opens this zone for sale (see WAVES). */
  wave: 1 | 2 | 3
  /** Frames this zone holds: its ring of cells, minus the heart and its glow. */
  capacity: number
  /**
   * Price in US cents, step by step. The zone moves one step up each time
   * another fifth of it is sold, so early buyers pay the least.
   */
  stepsCents: readonly number[]
}

// Nested squares around the center (100, 300 and 600 cells wide, then the
// whole wall), most expensive first.
export const ZONES: readonly Zone[] = [
  { id: 1, min: 451, max: 550, wave: 1, capacity: 100 * 100 - HEART_CELLS - HEART_GLOW_CELLS, stepsCents: [2900, 3900, 4900, 6900, 9900] },
  { id: 2, min: 351, max: 650, wave: 1, capacity: 300 * 300 - 100 * 100, stepsCents: [299, 399, 499, 699, 999] },
  { id: 3, min: 201, max: 800, wave: 2, capacity: 600 * 600 - 300 * 300, stepsCents: [199, 249, 299, 349, 399] },
  { id: 4, min: 0, max: WALL_SIZE - 1, wave: 3, capacity: WALL_SIZE * WALL_SIZE - 600 * 600, stepsCents: [149, 199, 249, 299, 349] },
]

/** The wall opens from the center out. A wave opens once the one before it is this far sold. */
export const WAVE_UNLOCK_SHARE = 0.5
/** The first frames to go live are founders: #1 to #FOUNDERS. */
export const FOUNDERS = 1000

export const isFounder = (number: number | null | undefined): boolean =>
  typeof number === 'number' && number >= 1 && number <= FOUNDERS

/** Frames sold so far in each zone (hidden ones still count: their cells stay taken). */
export type Sold = Readonly<Record<ZoneId, number>>
export const NOTHING_SOLD: Sold = { 1: 0, 2: 0, 3: 0, 4: 0 }

export interface ZonePrice {
  zone: Zone
  open: boolean
  sold: number
  /** Index into zone.stepsCents. */
  step: number
  priceCents: number
  /** Price after the next step up; null on the last step. */
  nextPriceCents: number | null
  /** Frames left at the current price (on the last step: frames left at all). */
  leftAtPrice: number
}

export interface Wave {
  n: 1 | 2 | 3
  zones: ZoneId[]
  open: boolean
  sold: number
  capacity: number
  /** Frames this wave must sell before the next one opens. */
  unlockAt: number
}

export interface Pricing {
  zones: ZonePrice[]
  waves: Wave[]
  /** Frames on the wall, all zones together. */
  totalSold: number
  foundersLeft: number
}

/** Where prices and waves stand, from how many frames each zone has sold. */
export function pricing(sold: Sold): Pricing {
  const waves: Wave[] = []
  for (const n of [1, 2, 3] as const) {
    const zs = ZONES.filter((z) => z.wave === n)
    const capacity = zs.reduce((s, z) => s + z.capacity, 0)
    const done = zs.reduce((s, z) => s + Math.min(sold[z.id] ?? 0, z.capacity), 0)
    const before = waves[n - 2]
    const open = !before || (before.open && before.sold >= before.unlockAt)
    waves.push({ n, zones: zs.map((z) => z.id), open, sold: done, capacity, unlockAt: Math.ceil(capacity * WAVE_UNLOCK_SHARE) })
  }
  const zones = ZONES.map((zone): ZonePrice => {
    const n = Math.min(Math.max(sold[zone.id] ?? 0, 0), zone.capacity)
    const steps = zone.stepsCents.length
    const step = Math.min(steps - 1, Math.floor((n * steps) / zone.capacity))
    const last = step === steps - 1
    const nextAt = last ? zone.capacity : Math.ceil(((step + 1) * zone.capacity) / steps)
    return {
      zone,
      open: waves[zone.wave - 1]!.open,
      sold: n,
      step,
      priceCents: zone.stepsCents[step]!,
      nextPriceCents: last ? null : zone.stepsCents[step + 1]!,
      leftAtPrice: nextAt - n,
    }
  })
  const totalSold = zones.reduce((s, z) => s + z.sold, 0)
  return { zones, waves, totalSold, foundersLeft: Math.max(0, FOUNDERS - totalSold) }
}

export const zonePrice = (p: Pricing, id: ZoneId): ZonePrice => p.zones[id - 1]!

export function zoneOfCell(x: number, y: number): Zone {
  for (const z of ZONES) {
    if (x >= z.min && x <= z.max && y >= z.min && y <= z.max) return z
  }
  return ZONES[ZONES.length - 1]!
}

/** A block that touches several zones belongs to the most expensive one. */
export function zoneOfFrame(x: number, y: number, size: number): Zone {
  let best = zoneOfCell(x, y)
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) {
      const z = zoneOfCell(x + i, y + j)
      if (z.id < best.id) best = z
    }
  }
  return best
}

export function isInsideWall(x: number, y: number, size: number = FRAME_SIZE): boolean {
  return Number.isInteger(x) && Number.isInteger(y) &&
    x >= 0 && y >= 0 && x + size <= WALL_SIZE && y + size <= WALL_SIZE
}

/** A cell of the heart's drawing. */
export function isHeartCell(x: number, y: number): boolean {
  return areaAt(x, y) === 1
}

/** A cell of the glow around the heart. */
export function isHeartGlow(x: number, y: number): boolean {
  return areaAt(x, y) === 2
}

/** The heart or its glow: never on sale. */
export function isHeartArea(x: number, y: number): boolean {
  const a = areaAt(x, y)
  return a === 1 || a === 2
}

/** Does a size x size block at (x, y) touch the heart or its glow? */
export function overlapsHeart(x: number, y: number, size: number): boolean {
  if (x + size <= AX || y + size <= AY || x >= AX + AW || y >= AY + AH) return false
  for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) if (isHeartArea(x + i, y + j)) return true
  return false
}

/** The heart frame itself: its box's corner and size. */
export function isHeart(x: number, y: number, size: number): boolean {
  return x === HEART.x && y === HEART.y && size === HEART.size
}

/** Every cell a frame holds: the drawing for the heart, its square for the rest. */
export function cellsOf(f: { x: number; y: number; size: number }): readonly { x: number; y: number }[] {
  if (isHeart(f.x, f.y, f.size)) return HEART_CELL_LIST
  const out: { x: number; y: number }[] = []
  for (let j = 0; j < f.size; j++) for (let i = 0; i < f.size; i++) out.push({ x: f.x + i, y: f.y + j })
  return out
}

/** Cells between a size x size block and the heart's glow (0: touching it). */
export function cellsToHeart(x: number, y: number, size = 1): number {
  let best = Infinity
  for (let k = 0; k < AREA.length; k++) {
    const a = AREA[k]
    if (a !== 1 && a !== 2) continue
    const hx = AX + (k % AW), hy = AY + Math.floor(k / AW)
    const dx = Math.max(0, x - hx, hx - (x + size - 1))
    const dy = Math.max(0, y - hy, hy - (y + size - 1))
    best = Math.min(best, Math.max(dx, dy))
  }
  return Math.max(0, best - 1)
}

export type PlacementError = 'out_of_bounds' | 'heart_not_for_sale'

/** Can a frame go on the cell (x, y)? */
export function placementError(x: number, y: number): PlacementError | null {
  if (!isInsideWall(x, y)) return 'out_of_bounds'
  if (isHeartArea(x, y)) return 'heart_not_for_sale'
  return null
}

/** Price of the frame on cell (x, y) right now, in US cents. */
export function priceOf(x: number, y: number, p: Pricing): number {
  return zonePrice(p, zoneOfCell(x, y).id).priceCents
}

/** Is the zone of cell (x, y) open for sale yet? */
export function isOpenCell(x: number, y: number, p: Pricing): boolean {
  return zonePrice(p, zoneOfCell(x, y).id).open
}

/** "$4.99", "$99", "$10,000". */
export function formatUsd(cents: number): string {
  const whole = cents % 100 === 0
  return '$' + (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  })
}

// Points: the buyers' ranking (the owner's decision, 26.12.2026). Only the
// zone counts: not the price paid (it grows, so early buyers would lose) and
// not the tags. A frame bought for oneself counts for its buyer; a gift counts
// for nobody, and the heart is out of it.

/** Points one frame gives its buyer, by zone. */
export const ZONE_POINTS: Readonly<Record<ZoneId, number>> = { 1: 100, 2: 10, 3: 5, 4: 3 }

/** How many frames someone has in each zone. */
export type ZoneCounts = Readonly<Record<ZoneId, number>>

/** Points of a buyer with this many frames in each zone. */
export const pointsOf = (n: ZoneCounts): number => ZONES.reduce((s, z) => s + n[z.id] * ZONE_POINTS[z.id], 0)

/** The ranking's order: most points first; between equals, whoever got there first (their last purchase, ms). */
export const byPoints = (a: { points: number; reachedAt: number }, b: { points: number; reachedAt: number }): number =>
  b.points - a.points || a.reachedAt - b.reachedAt

const TLDS = 'com|net|org|io|ru|uz|me|co|app|dev|xyz|info|link|ly|gg|tv|ai|site|online|store|shop|biz|us|uk|de|fr|kz|ua|by|to|cc|so|in|eu|page|live|club|pro|top'
const LINK_PATTERNS: readonly RegExp[] = [
  /https?:\/\//i,
  /\bwww\s*\./i,
  new RegExp(`\\b[a-z0-9-]{2,}\\s*(?:\\.|\\(dot\\)|\\[dot\\]|\\sdot\\s)\\s*(?:${TLDS})\\b`, 'i'),
]

/** True when the text holds a link. Bare @handles are allowed and ignored. */
export function containsLink(text: string): boolean {
  const withoutHandles = text.replace(/@[\w.]+/g, ' ')
  return LINK_PATTERNS.some((re) => re.test(withoutHandles))
}

// Tags: small badges on a frame's card, story card and the wall's filter.
// Founder, lucky numbers and heart neighbours follow from the frame alone;
// first wave, first in zone and last spot need the wall's milestones.

/** The single cells right outside the heart's glow, corners included: the closest spots on sale. */
export const HEART_NEIGHBOURS = countArea(3)

export function isHeartNeighbour(x: number, y: number, size: number): boolean {
  return size === 1 && areaAt(x, y) === 3
}

export type LuckyKind = 'one' | 'repdigit' | 'round' | 'straight'

/** #1, #777, #5000, #12345: numbers people chase. */
export function luckyKind(number: number | null | undefined): LuckyKind | null {
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) return null
  if (number === 1) return 'one'
  const d = String(number)
  if (d.length < 3) return null
  if (/^(\d)\1+$/.test(d)) return 'repdigit'
  if (/^[1-9]0+$/.test(d)) return 'round'
  if ('123456789'.startsWith(d)) return 'straight'
  return null
}

export interface ZoneMilestones {
  /** Number of the zone's first frame; null while it has none. */
  first: number | null
  /** Number of the frame that sold the zone out; null until it is sold out. */
  last: number | null
}

export interface Milestones {
  /**
   * Number of the frame that opened wave 2 (the one that sold wave 1 half
   * out). Every frame up to it is from the first wave; null while wave 2 is
   * still closed, so every frame so far is.
   */
  firstWaveLast: number | null
  zones: Record<ZoneId, ZoneMilestones>
}

export const NO_MILESTONES: Milestones = {
  firstWaveLast: null,
  zones: { 1: { first: null, last: null }, 2: { first: null, last: null }, 3: { first: null, last: null }, 4: { first: null, last: null } },
}

/**
 * Milestones from the frames on the wall (active and hidden: hidden frames
 * keep their cells). The API works out the same with SQL; the demo wall and
 * the tests use this.
 */
export function milestonesOf(frames: readonly { number: number | null; x: number; y: number; size: number }[]): Milestones {
  const sold = frames
    .filter((f) => f.size === 1 && typeof f.number === 'number')
    .sort((a, b) => a.number! - b.number!)
  const zones = structuredClone(NO_MILESTONES.zones)
  const count: Record<ZoneId, number> = { ...NOTHING_SOLD }
  const wave1 = ZONES.filter((z) => z.wave === 1)
  const unlockAt = Math.ceil(wave1.reduce((s, z) => s + z.capacity, 0) * WAVE_UNLOCK_SHARE)
  let inWave1 = 0
  let firstWaveLast: number | null = null
  for (const f of sold) {
    const z = zoneOfCell(f.x, f.y)
    count[z.id]++
    if (zones[z.id].first === null) zones[z.id].first = f.number
    if (count[z.id] === z.capacity) zones[z.id].last = f.number
    if (z.wave === 1 && ++inWave1 === unlockAt) firstWaveLast = f.number
  }
  return { firstWaveLast, zones }
}

export type TagId = 'founder' | 'first-wave' | 'first-in-zone' | 'last-spot' | 'lucky' | 'heart-neighbour'

export interface Tag {
  id: TagId
  label: string
  /** One line on what the tag means. */
  title: string
}

const LUCKY: Record<LuckyKind, Tag> = {
  one: { id: 'lucky', label: 'Number one', title: 'The very first frame on the wall' },
  repdigit: { id: 'lucky', label: 'Lucky number', title: 'A number of one repeated digit' },
  round: { id: 'lucky', label: 'Round number', title: 'A round number' },
  straight: { id: 'lucky', label: 'Straight', title: 'A straight run of digits: 123…' },
}

/**
 * Tags of a frame, most special first. Without milestones (prices not loaded
 * yet) only the tags that follow from the frame alone are given.
 */
export function tagsOf(f: { number: number | null; x: number; y: number; size: number }, m: Milestones | null): Tag[] {
  const tags: Tag[] = []
  const heart = isHeart(f.x, f.y, f.size)
  if (isFounder(f.number)) tags.push({ id: 'founder', label: 'Founder', title: `One of the first ${FOUNDERS.toLocaleString('en-US')} frames on the wall` })
  if (m && !heart && f.number !== null) {
    const z = m.zones[zoneOfFrame(f.x, f.y, f.size).id]
    if (z.first === f.number) tags.push({ id: 'first-in-zone', label: 'First in zone', title: 'The first frame in its zone' })
    if (z.last === f.number) tags.push({ id: 'last-spot', label: 'Last spot', title: 'Took the last free spot in its zone' })
    if (m.firstWaveLast === null || f.number <= m.firstWaveLast) {
      tags.push({ id: 'first-wave', label: 'First wave', title: 'Bought before the second wave opened' })
    }
  }
  const lucky = luckyKind(f.number)
  if (lucky) tags.push(LUCKY[lucky])
  if (isHeartNeighbour(f.x, f.y, f.size)) {
    tags.push({ id: 'heart-neighbour', label: 'Heart neighbour', title: `Right next to the heart · one of ${HEART_NEIGHBOURS} spots` })
  }
  return tags
}

/**
 * The tags a frame's card and story card show as wax seals: "First wave" waits
 * for the second wave to open, until then every frame has it.
 */
export function cardTagsOf(f: { number: number | null; x: number; y: number; size: number }, m: Milestones | null): Tag[] {
  return tagsOf(f, m).filter((t) => t.id !== 'first-wave' || !m || m.firstWaveLast !== null)
}
