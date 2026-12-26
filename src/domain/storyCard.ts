// The story card, 9:16: "the charter" (owner's pick of three, 27.12.2026). The
// frame's card from the site as a thing to hold: the leather folio with the
// photo in pewter, wax seals hanging from it, over the wall.
//
// This file says where everything goes; it is the same in the site and the API.
// The API draws the card with sharp (src/domain/story.ts), the demo site on a
// canvas (app/canvas/demoStory.ts). The art itself is the site's
// (app/canvas/storyArt.ts); the API has it as small PNGs (assets/story).
import { isHeart, type TagId } from './wall.ts'

export const STORY = { w: 1080, h: 1920 } as const

/** The art, in art pixels of `u` px each. Everything sits on this grid. */
export const STORY_ART = {
  u: 8,
  w: STORY.w / 8,
  h: STORY.h / 8,
  /** The leather cover. */
  folio: { x: 8, y: 28, w: 119, h: 155 },
  /** The pewter frame round the photo: its rail, its top edge, the photo's side with a name on one line and on two. */
  frame: { rail: 6, y: 68, photo: 57, small: 51 },
  /** A seal's sheet, where it starts (under the page), its ribbon down to the cover's front edge, and how much lower each next seal hangs. */
  seal: { w: 15, h: 36, y: 169, len: 14, edge: 13, hang: [0, 3, 1] },
} as const

export type StorySeal = TagId | 'heart'
/** Inter for what people write, the pixel fonts for the wall's own words. */
export type StoryFace = 'regular' | 'semibold' | 'blackletter' | 'number' | 'pixel'

export interface StoryCard {
  number: number | null
  x: number
  y: number
  size: number
  name: string
  /** The zone's name: "Arteries". */
  zone: string
  /** The tags its card shows (cardTagsOf in wall.ts). */
  tags: readonly { id: TagId; label: string }[]
  /** The site, at the foot: "remember.me". */
  site: string
}

/** One line of words, centred on the card; y is its baseline, `drop` how far below it its dark copy lies. All px. */
export interface StoryLine { text: string; y: number; px: number; face: StoryFace; color: string; drop?: number }
export interface StoryBox { x: number; y: number; w: number; h: number; color: string }

export interface StoryPlan {
  /** The photo, px: it reaches an art pixel under the frame all round. */
  photo: { x: number; y: number; side: number }
  /** The frame's top-left corner and the photo's side in it, art pixels. */
  frame: { x: number; y: number; photo: number }
  /** Seals, left to right: art pixels, `hang` an index of STORY_ART.seal.hang. */
  seals: { id: StorySeal; x: number; hang: number }[]
  /** Flat boxes over the art, px, under the words. */
  boxes: StoryBox[]
  lines: StoryLine[]
}

/** How wide a line of words is, px. */
export type StoryWidth = (text: string, face: StoryFace, px: number) => number | Promise<number>

/** The dark every shadow and outline is drawn in. */
export const STORY_DARK = '#07050A'
/** The widest a line may be on the page. */
const PAGE_W = 740
const NAME = { px: 68, small: 52 }

/** A name on one line, or a long one on the two most even lines. */
async function nameLines(name: string, width: StoryWidth): Promise<{ lines: string[]; px: number }> {
  const words = name.trim().split(/\s+/)
  const one = words.join(' ')
  const whole = await width(one, 'semibold', NAME.px)
  if (whole <= PAGE_W) return { lines: [one], px: NAME.px }
  if (whole * NAME.small / NAME.px <= PAGE_W) return { lines: [one], px: NAME.small }
  let lines = [one], widest = whole
  if (words.length > 1) {
    const each = await Promise.all(words.map((w) => width(w, 'semibold', NAME.px)))
    const space = Math.max(0, (whole - each.reduce((s, w) => s + w, 0)) / (words.length - 1))
    const row = (from: number, to: number) => each.slice(from, to).reduce((s, w) => s + w, 0) + space * (to - from - 1)
    for (let i = 1; i < words.length; i++) {
      const w = Math.max(row(0, i), row(i, words.length))
      if (w < widest) {
        widest = w
        lines = [words.slice(0, i).join(' '), words.slice(i).join(' ')]
      }
    }
  }
  return { lines, px: Math.min(NAME.small, Math.floor(NAME.px * PAGE_W / widest)) }
}

/** What the card says under the name: its tags, or where it is. */
export function storyMeta(f: Pick<StoryCard, 'x' | 'y' | 'size' | 'zone' | 'tags'>, shown = f.tags.length): string {
  if (isHeart(f.x, f.y, f.size)) return 'The center of the wall · one of one'
  if (!f.tags.length) return `${f.zone} · Cell (${f.x}, ${f.y})`
  const more = f.tags.length - shown
  return [...f.tags.slice(0, shown).map((t) => t.label), ...(more > 0 ? [`+${more}`] : [])].join(' · ')
}

/** Where everything on a frame's card goes. */
export async function storyPlan(f: StoryCard, width: StoryWidth): Promise<StoryPlan> {
  const { u, w: artW, folio, frame, seal } = STORY_ART
  const heart = isHeart(f.x, f.y, f.size)
  const lines: StoryLine[] = []
  const boxes: StoryBox[] = []
  /** The size at which the words are no wider than `max`. */
  const fit = async (text: string, face: StoryFace, px: number, max: number) => {
    const w = await width(text, face, px)
    return w > max ? Math.floor(px * max / w) : px
  }

  // Instagram's own buttons cover the top 230 px and the bottom 240: the words stay between.
  const title = { px: 100, face: 'blackletter', color: '#EE6A55', drop: 6 } as const
  const first = folio.y * u + 170
  if (heart || !f.number) {
    lines.push({ ...title, text: heart ? 'I own the heart' : "I'm on", y: first })
    lines.push({ ...title, text: heart ? 'of the wall' : 'the wall', y: first + 90 })
  } else {
    const number = `#${f.number.toLocaleString('en-US')}`
    lines.push({ ...title, text: "I'm heartbeat", y: first })
    lines.push({ text: number, y: first + 116, px: await fit(number, 'number', 128, 720), face: 'number', color: '#F6E4DF', drop: 6 })
  }

  const name = await nameLines(f.name, width)
  const photo = name.lines.length > 1 ? frame.small : frame.photo
  const outer = photo + 2 * frame.rail
  const at = { x: (artW - outer) / 2, y: frame.y, photo }
  let y = (at.y + outer) * u + 22 + name.px
  for (const text of name.lines) {
    lines.push({ text, y, px: name.px, face: 'semibold', color: '#EE6A55' })
    y += Math.round(name.px * 1.12)
  }
  y -= Math.round(name.px * 1.12)

  // Every tag has its seal; the words name as many as can be read.
  let shown = f.tags.length
  let meta = storyMeta(f), px = await fit(meta, 'regular', 31, PAGE_W)
  while (px < 26 && shown > 1) {
    meta = storyMeta(f, --shown)
    px = await fit(meta, 'regular', 31, PAGE_W)
  }
  lines.push({ text: meta, y: y + 46, px, face: 'regular', color: '#B3A3A7' })

  // The rule with its diamond, as on the site's cards.
  const mid = STORY.w / 2, rule = y + 76
  boxes.push({ x: mid - 110, y: rule - 2, w: 84, h: 4, color: '#7A2A30' }, { x: mid + 26, y: rule - 2, w: 84, h: 4, color: '#7A2A30' })
  for (const [dx, dy, w] of [[-2, -10, 4], [-6, -6, 12], [-10, -2, 8], [2, -2, 8], [-6, 2, 12], [-2, 6, 4]] as const) {
    boxes.push({ x: mid + dx, y: rule + dy, w, h: 4, color: '#CF312A' })
  }
  lines.push({ text: 'On the wall. Forever.', y: rule + 52, px: 42, face: 'pixel', color: '#EDE3E5' })

  // The foot, under the seals, on a dark plate: the words do not get lost among the faces.
  const foot = `The Living Wall · ${f.site}`
  const footPx = await fit(foot, 'regular', 28, 940)
  const cells = Math.ceil(await width(foot, 'regular', footPx) / u) + 5
  const plate = cells + (cells % 2 === artW % 2 ? 0 : 1)
  boxes.push({ x: (artW - plate) / 2 * u, y: 1640, w: plate * u, h: 56, color: 'rgba(7, 5, 10, 0.82)' })
  lines.push({ text: foot, y: 1676, px: footPx, face: 'regular', color: '#C9AEB4', drop: 3 })

  // Odd widths and odd gaps: the row stays on the grid. Many seals hang closer.
  const ids: StorySeal[] = [...(heart ? ['heart' as const] : []), ...f.tags.map((t) => t.id)]
  const gap = ids.length > 4 ? 3 : 5
  const row = ids.length * seal.w + (ids.length - 1) * gap
  const seals = ids.map((id, i) => ({ id, x: (artW - row) / 2 + i * (seal.w + gap), hang: i % seal.hang.length }))

  return {
    photo: { x: (at.x + frame.rail - 1) * u, y: (at.y + frame.rail - 1) * u, side: (photo + 2) * u },
    frame: at, seals, boxes, lines,
  }
}
