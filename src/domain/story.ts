// The 9:16 story card of a frame, "the charter": a 1080×1920 JPEG for
// Instagram, TikTok and friends. Where everything goes is shared with the site
// (storyCard.ts). The art is the site's own, printed there into small PNGs
// (assets/story, `npm run story-art` in the web repo) and blown up here. Text
// is set by Pango with the bundled fonts, so the card looks the same on every
// server, whatever fonts it has installed.
import sharp, { type OverlayOptions, type Sharp } from 'sharp'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { STORY, STORY_ART, STORY_DARK, storyPlan, type StoryCard, type StoryFace, type StoryLine } from './storyCard.ts'
import { swatchOf } from './swatches.ts'
import { zoneOfFrame, type ZoneId } from './wall.ts'

export const STORY_W = STORY.w
export const STORY_H = STORY.h
export const STORY_MIME = 'image/jpeg'

const ASSETS = join(import.meta.dirname, '..', '..', 'assets')

/** The rings of the living wall, from the heart out, as on the site (tiers.ts). */
const ZONE_NAME: Record<ZoneId, string> = { 1: 'Chambers', 2: 'Arteries', 3: 'Veins', 4: 'Capillaries' }

export interface StoryFrame extends Omit<StoryCard, 'zone'> {
  id: number
  photo: Buffer | null
}

export const initialsOf = (name: string) =>
  name.trim().split(/\s+/).map((w) => [...w][0] ?? '').join('').slice(0, 2).toUpperCase() || '?'

// ---- words ----

/**
 * `rise`: from the top of a line's picture (see `text`) down to its baseline;
 * `lean`: how far right of the middle its words come out. In font sizes.
 */
const FACES: Record<StoryFace, { family: string; file: string; rise: number; lean?: number }> = {
  regular: { family: 'Inter', file: 'Inter-Regular.otf', rise: 1.925 },
  semibold: { family: 'Inter SemiBold', file: 'Inter-SemiBold.otf', rise: 1.925 },
  // The comma: without it Pango reads the 12 as a size.
  blackletter: { family: 'Jacquard 12,', file: 'Jacquard12-Regular.ttf', rise: 1.24 },
  number: { family: 'Doto Black', file: 'Doto-Black.ttf', rise: 1.385, lean: 0.05 },
  pixel: { family: 'Pixelify Sans', file: 'PixelifySans-Regular.ttf', rise: 1.275 },
}

const escXml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!)

async function pango(markup: string, face: StoryFace, px: number) {
  const { family, file } = FACES[face]
  const { data, info } = await sharp({
    text: { text: markup, font: `${family} ${px}`, fontfile: join(ASSETS, 'fonts', file), rgba: true, dpi: 72 },
  }).png().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

const widthOf = async (text: string, face: StoryFace, px: number) => (await pango(escXml(text), face, px)).width

/**
 * One line of text as a transparent PNG. Pango crops it to its ink, which
 * loses the baseline: an unseen bar twice the size at both ends makes the top
 * the same for all words, and keeps the middle in the middle.
 */
function text(s: string, face: StoryFace, px: number, color: string) {
  const bar = '<span size="200%" fgalpha="1">|</span>'
  return pango(`<span foreground="${color}">${bar}${escXml(s)}${bar}</span>`, face, px)
}

/** A line's words centred on the card, over their dark copy. */
async function lineLayers(l: StoryLine): Promise<OverlayOptions[]> {
  const at = async (color: string, down: number): Promise<OverlayOptions> => {
    const img = await text(l.text, l.face, l.px, color)
    const { rise, lean = 0 } = FACES[l.face]
    return { input: img.data, left: Math.round((STORY_W - img.width) / 2 - lean * l.px), top: Math.round(l.y + down - rise * l.px) }
  }
  return Promise.all([...(l.drop ? [at(STORY_DARK, l.drop)] : []), at(l.color, 0)])
}

// ---- pictures ----

const read = new Map<string, Promise<Buffer>>()
/** A picture of the art, read once. */
function art(name: string): Promise<Buffer> {
  let p = read.get(name)
  if (!p) {
    read.set(name, p = readFile(join(ASSETS, 'story', `${name}.png`)))
    p.catch(() => read.delete(name))
  }
  return p
}

/** Art blown up to px, its pixels square. */
const blow = (img: Sharp, w: number, h: number) =>
  img.resize(w * STORY_ART.u, h * STORY_ART.u, { kernel: 'nearest' }).png({ compressionLevel: 1 }).toBuffer()

/** The photo cut to a square, or the frame's swatch with the initials: what the site shows without one. */
async function face(f: StoryFrame, side: number): Promise<Buffer> {
  if (f.photo) {
    try {
      return await sharp(f.photo).rotate().resize(side, side, { fit: 'cover' }).png({ compressionLevel: 1 }).toBuffer()
    } catch { /* a broken photo: the initials */ }
  }
  const [color, ink] = swatchOf(f.id, f.x, f.y, f.size)
  const px = Math.round(side * 0.36)
  const letters = await text(initialsOf(f.name), 'semibold', px, ink)
  return sharp({ create: { width: side, height: side, channels: 4, background: color } })
    .composite([{
      input: letters.data,
      left: Math.round((side - letters.width) / 2),
      // The capitals' middle in the middle.
      top: Math.round(side / 2 + px * 0.364 - FACES.semibold.rise * px),
    }])
    .png().toBuffer()
}

/** Renders the story card. Pure: same input, same picture. */
export async function renderStory(f: StoryFrame): Promise<Buffer> {
  const { u, w, h, seal } = STORY_ART
  const plan = await storyPlan({ ...f, zone: ZONE_NAME[zoneOfFrame(f.x, f.y, f.size).id] }, widthOf)

  const wall = async () => {
    const [ground, pages, ...seals] = await Promise.all([art('ground'), art('pages'), ...plan.seals.map((s) => art(`seal-${s.id}-${s.hang}`))])
    const flat = await sharp(ground)
      .composite([...seals.map((input, i) => ({ input, left: plan.seals[i]!.x, top: seal.y })), { input: pages!, left: 0, top: 0 }])
      .png().toBuffer()
    return blow(sharp(flat), w, h)
  }
  const frame = async () => {
    const img = sharp(await art(`frame-${plan.frame.photo}`))
    const size = await img.metadata()
    return blow(img, size.width, size.height)
  }
  const boxes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${STORY_W}" height="${STORY_H}" shape-rendering="crispEdges">${
    plan.boxes.map((b) => `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="${b.color}"/>`).join('')}</svg>`)

  const [ground, photo, rails, ...lines] = await Promise.all([
    wall(), face(f, plan.photo.side), frame(), ...plan.lines.map(lineLayers),
  ])
  return sharp(ground)
    .composite([
      { input: photo, left: plan.photo.x, top: plan.photo.y },
      { input: rails, left: plan.frame.x * u, top: plan.frame.y * u },
      { input: boxes, left: 0, top: 0 },
      ...lines.flat(),
    ])
    .flatten({ background: STORY_DARK })
    // Whole colour, not halved: red pixel art smears without it.
    .jpeg({ quality: 88, chromaSubsampling: '4:4:4', mozjpeg: true })
    .toBuffer()
}
