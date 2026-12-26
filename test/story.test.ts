import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { initialsOf, renderStory, STORY_H, STORY_W, type StoryFrame } from '../src/domain/story.ts'
import { STORY, STORY_ART, storyMeta, storyPlan, type StoryCard, type StorySeal } from '../src/domain/storyCard.ts'
import { cardTagsOf, HEART, NO_MILESTONES, type Milestones, type Tag } from '../src/domain/wall.ts'
import { siteLabelOf } from '../src/stories.ts'

const base: StoryFrame = { id: 7, number: 4812, x: 530, y: 612, size: 1, name: 'Aziza K.', photo: null, tags: [], site: 'remember.me' }
const heart = { ...base, x: HEART.x, y: HEART.y, size: HEART.size }
/** Every tag there is, on one frame. */
const everything: Milestones = { firstWaveLast: 5, zones: { ...NO_MILESTONES.zones, 1: { first: 1, last: 1 } } }
const allTags = cardTagsOf({ number: 1, x: 486, y: 500, size: 1 }, everything)
const plan = (f: Partial<StoryCard> = {}) => storyPlan({ ...base, zone: 'Arteries', ...f }, (s, _face, px) => s.length * px * 0.55)
const words = async (f: Partial<StoryCard> = {}) => (await plan(f)).lines.map((l) => l.text)

test('what the card says', async () => {
  assert.deepEqual(await words(), ["I'm heartbeat", '#4,812', 'Aziza K.', 'Arteries · Cell (530, 612)', 'On the wall. Forever.', 'The Living Wall · remember.me'])
  assert.deepEqual((await words({ number: null })).slice(0, 2), ["I'm on", 'the wall'])
  const { zone, tags } = { zone: 'Chambers', tags: [] as Tag[] }
  assert.deepEqual((await words(heart)).slice(0, 4), ['I own the heart', 'of the wall', 'Aziza K.', storyMeta({ ...heart, zone, tags })])
})

test('tags: a seal each, their names while they can be read', async () => {
  const three = cardTagsOf({ number: 777, x: 486, y: 500, size: 1 }, null)
  assert.equal(storyMeta({ ...base, zone: '', tags: three }), 'Founder · Lucky number · Heart neighbour')
  assert.equal(allTags.length, 6)
  const p = await plan({ tags: allTags })
  assert.deepEqual(p.seals.map((s) => s.id), allTags.map((t) => t.id))
  const meta = p.lines.find((l) => l.text.startsWith('Founder'))!
  assert.match(meta.text, / · \+\d$/)
  assert.ok(meta.px >= 26)
  assert.deepEqual((await plan(heart)).seals.map((s) => s.id), ['heart'])
})

test('“First wave” waits for the second wave', () => {
  const f = { number: 3, x: 530, y: 612, size: 1 }
  const has = (m: Milestones | null) => cardTagsOf(f, m).some((t) => t.id === 'first-wave')
  assert.equal(has(NO_MILESTONES), false)
  assert.equal(has({ ...NO_MILESTONES, firstWaveLast: 5 }), true)
})

test('everything sits on the art’s grid, inside the card, the words clear of Instagram’s buttons', async () => {
  const long = 'Bartholomew Maximilian von Wolkenstein-II'
  for (const f of [{}, heart, { name: long }, { name: 'W'.repeat(40) }, { tags: allTags, name: long, number: 1_002_001 }, { tags: allTags.slice(0, 4) }, { site: 'a.very.long.host.example.com/with/a/path/that/goes/on/and/on' }]) {
    const p = await plan(f)
    for (const v of [p.frame.x, p.frame.y, ...p.seals.map((s) => s.x), p.photo.x / 8, p.boxes.at(-1)!.x / 8]) assert.ok(Number.isInteger(v), `${v}`)
    for (const s of p.seals) assert.ok(s.x > STORY_ART.folio.x && s.x + STORY_ART.seal.w < STORY_ART.folio.x + STORY_ART.folio.w)
    for (const b of p.boxes) assert.ok(b.x >= 0 && b.x + b.w <= STORY.w)
    for (const l of p.lines) {
      assert.ok(l.y - l.px * 0.75 > 230 && l.y <= 1680, `${l.text}: ${l.y}`)
      assert.ok(l.text.length * l.px * 0.55 <= 941, l.text)
    }
    // Nothing runs off the page: the last words on it stay above its bottom frame.
    assert.ok(p.lines.at(-2)!.y < 1345, `${p.lines.at(-2)!.y}`)
  }
})

test('a long name takes the two most even lines, and the photo gives way', async () => {
  const one = await plan(), two = await plan({ name: 'Bartholomew Maximilian von Wolkenstein-II' })
  assert.ok(two.lines.some((l) => l.text === 'Bartholomew Maximilian') && two.lines.some((l) => l.text === 'von Wolkenstein-II'))
  assert.ok(two.frame.photo < one.frame.photo)
})

test('all the art is there', async () => {
  const seals: StorySeal[] = ['heart', ...allTags.map((t) => t.id)]
  const { w, h, seal, frame } = STORY_ART
  const want: [string, number, number][] = [
    ['ground', w, h], ['pages', w, h],
    ...[frame.photo, frame.small].map((n): [string, number, number] => [`frame-${n}`, n + 14, n + 15]),
    ...seals.flatMap((id) => seal.hang.map((_, i): [string, number, number] => [`seal-${id}-${i}`, seal.w, seal.h])),
  ]
  for (const [name, width, height] of want) {
    const file = join(import.meta.dirname, '..', 'assets', 'story', `${name}.png`)
    assert.ok(existsSync(file), `${name}: run npm run story-art in the web repo`)
    const m = await sharp(file).metadata()
    assert.deepEqual([m.width, m.height], [width, height], name)
  }
})

test('initials', () => {
  assert.equal(initialsOf('aziza karimova'), 'AK')
  assert.equal(initialsOf('Тимур'), 'Т')
  assert.equal(initialsOf('  '), '?')
})

test('site label drops the scheme and trailing slash', () => {
  assert.equal(siteLabelOf('https://ramirkolesnik.github.io/remember-me-web/'), 'ramirkolesnik.github.io/remember-me-web')
  assert.equal(siteLabelOf('https://www.remember.me'), 'remember.me')
})

const photo = await sharp({ create: { width: 512, height: 512, channels: 3, background: '#20c040' } }).jpeg().toBuffer()
/** The card's pixels: the box of those that pass, px. */
async function find(card: Buffer, hit: (r: number, g: number, b: number) => boolean, from: number, to: number, fromX = 0) {
  const { data, info } = await sharp(card).raw().toBuffer({ resolveWithObject: true })
  const box = { left: Infinity, right: 0, top: Infinity, bottom: 0 }
  for (let y = from; y < to; y++) {
    for (let x = fromX; x < STORY_W; x++) {
      const o = (y * info.width + x) * info.channels
      if (!hit(data[o]!, data[o + 1]!, data[o + 2]!)) continue
      box.left = Math.min(box.left, x); box.right = Math.max(box.right, x + 1)
      box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y + 1)
    }
  }
  return box
}

test('renders a 1080×1920 JPEG, the photo in its frame', async () => {
  const card = await renderStory({ ...base, photo })
  const meta = await sharp(card).metadata()
  assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', STORY_W, STORY_H])
  const p = await plan(), box = await find(card, (r, g, b) => g > 120 && r < 90 && b < 110, 400, 1200)
  const side = p.frame.photo * 8
  assert.ok(Math.abs(box.right - box.left - side) <= 16 && Math.abs((box.left + box.right) / 2 - STORY_W / 2) <= 9, JSON.stringify(box))
})

test('words stand on their baselines, in the middle', async () => {
  // The number: the brightest thing on the page. Its digits have no tails.
  const card = await renderStory({ ...base, number: 777 })
  const p = await plan({ number: 777 })
  const line = p.lines[1]!
  const box = await find(card, (r, g, b) => r > 215 && g > 200 && b > 190, line.y - 110, line.y + 25)
  assert.ok(Math.abs(box.bottom - line.y) <= 2, `${box.bottom} for ${line.y}`)
  assert.ok(Math.abs((box.left + box.right) / 2 - STORY_W / 2) <= 3, JSON.stringify(box))
  // The blackletter line: the feet of its last letters, "eat", where nothing hangs lower.
  const title = p.lines[0]!
  const feet = await find(card, (r, g, b) => r > 200 && g > 85 && g < 130 && b < 110, title.y - 60, title.y + 25, 700)
  assert.ok(Math.abs(feet.bottom - title.y) <= 2, `${feet.bottom} for ${title.y}`)
})

test('a broken photo falls back to initials; long names, every tag and markup in a name still draw', async () => {
  for (const f of [
    { ...base, photo: Buffer.from('not an image'), name: 'Bartholomew Maximilian von Wolkenstein-II', number: 999_999 },
    { ...base, tags: allTags, name: '<b>A&B</b> "C"' }, { ...heart, photo }, { ...base, name: 'Nguyễn Thị Ánh', number: null },
  ]) assert.equal((await sharp(await renderStory(f)).metadata()).height, STORY_H)
})
