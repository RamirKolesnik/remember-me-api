import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  byPoints, CELL_PX, cellsOf, cellsToHeart, containsLink, formatUsd, HEART, HEART_ART, HEART_CELLS, HEART_COLORS, HEART_GLOW_CELLS,
  HEART_PRICE_FROM, isFounder, isHeart, isHeartArea, isHeartCell, isHeartGlow, isOpenCell, NOTHING_SOLD,
  overlapsHeart, placementError, pointsOf, WALL_SIZE, priceOf, pricing, zoneOfCell, zoneOfFrame, ZONE_POINTS, zonePrice, ZONES,
} from '../src/domain/wall.ts'

test('zones are nested squares around the center', () => {
  assert.equal(zoneOfCell(500, 500).id, 1)
  assert.equal(zoneOfCell(451, 550).id, 1)
  assert.equal(zoneOfCell(450, 500).id, 2)
  assert.equal(zoneOfCell(351, 650).id, 2)
  assert.equal(zoneOfCell(350, 500).id, 3)
  assert.equal(zoneOfCell(201, 201).id, 3)
  assert.equal(zoneOfCell(200, 500).id, 4)
  assert.equal(zoneOfCell(0, 1001).id, 4)
  // Every zone is centered on the wall, like the heart.
  for (const z of ZONES) assert.equal(z.min, WALL_SIZE - 1 - z.max)
})

test('a cell is 80 px and the heart block sits in the dearest zone', () => {
  assert.equal(CELL_PX, 80)
  assert.equal(zoneOfFrame(HEART.x, HEART.y, HEART.size).id, 1)
  assert.equal(zoneOfFrame(449, 500, 3).id, 1)
})

test('prices print the way buyers read them', () => {
  assert.equal(formatUsd(499), '$4.99')
  assert.equal(formatUsd(2499), '$24.99')
  assert.equal(formatUsd(9900), '$99')
  assert.equal(formatUsd(1_000_000), '$10,000')
})

test('the heart is drawn in cells at the center, not for sale on the site', () => {
  // The drawing: 35 rows of 25 cells, every character a known colour or empty.
  assert.equal(HEART_ART.length, HEART.h)
  for (const row of HEART_ART) {
    assert.equal(row.length, HEART.w)
    for (const ch of row) assert.ok(ch === '.' || HEART_COLORS[ch], `unknown pixel ${ch}`)
  }
  assert.deepEqual({ x: HEART.x, y: HEART.y, w: HEART.w, h: HEART.h, size: HEART.size }, { x: 488, y: 483, w: 25, h: 35, size: 35 })
  // Centered on the wall to half a cell (an odd width can't do better).
  assert.equal(WALL_SIZE, 1002)
  assert.ok(Math.abs(HEART.cx - WALL_SIZE / 2) <= 0.5 && Math.abs(HEART.cy - WALL_SIZE / 2) <= 0.5)
  assert.equal(HEART_PRICE_FROM, 10_000)
  assert.equal(HEART_CELLS, 695)
  assert.equal(HEART_GLOW_CELLS, 126)
  assert.ok(isHeart(HEART.x, HEART.y, HEART.size))
  assert.ok(!isHeart(500, 500, 1) && !isHeart(495, 495, 12))
  // The heart frame holds exactly the drawing.
  const cells = cellsOf(HEART)
  assert.equal(cells.length, HEART_CELLS)
  assert.ok(cells.every((c) => isHeartCell(c.x, c.y)))
  assert.equal(cellsOf({ x: 10, y: 20, size: 1 }).length, 1)
  // The middle of the wall is heart; the box's empty corner is not, but its glow is close.
  assert.ok(isHeartCell(500, 500) && isHeartCell(501, 501))
  assert.ok(!isHeartCell(HEART.x, HEART.y) && !isHeartArea(HEART.x, HEART.y))
  for (const [x, y] of [[500, 500], [488, 500], [500, 483], [512, 505]]) {
    assert.ok(isHeartCell(x!, y!), `${x},${y} is in the heart`)
    assert.equal(placementError(x!, y!), 'heart_not_for_sale')
  }
  // One ring of glow around the drawing: not for sale either.
  assert.ok(isHeartGlow(487, 500) && isHeartGlow(500, 482) && isHeartGlow(513, 505))
  assert.equal(placementError(487, 500), 'heart_not_for_sale')
  assert.equal(placementError(486, 500), null)
  assert.equal(placementError(500, 481), null)
  assert.equal(placementError(514, 505), null)
  assert.equal(placementError(HEART.x, HEART.y), null) // the box's empty corner is on sale
  assert.ok(overlapsHeart(485, 499, 3) && !overlapsHeart(484, 499, 2))
})

test('cells to the heart count from its glow', () => {
  assert.equal(cellsToHeart(486, 500), 0)
  assert.equal(cellsToHeart(480, 500), 6)
  assert.equal(cellsToHeart(500, 470), 11)
  assert.equal(cellsToHeart(500, 500), 0)
})

test('bounds', () => {
  assert.equal(placementError(1001, 1001), null)
  assert.equal(placementError(1002, 0), 'out_of_bounds')
  assert.equal(placementError(-1, 0), 'out_of_bounds')
  assert.equal(placementError(1.5, 0), 'out_of_bounds')
})

test('links are caught, handles are not', () => {
  for (const t of ['see https://x.com', 'www.site.org', 'go to mysite.com', 'mysite dot com', 'shop(dot)uz', 'example . io']) {
    assert.equal(containsLink(t), true, t)
  }
  for (const t of ['Say hi — @aziza.draws', 'Was here. 2026.', 'I love dots...', '@name.me on insta', 'v1.0 forever']) {
    assert.equal(containsLink(t), false, t)
  }
})

test('zones hold the whole wall, minus the heart and its glow', () => {
  // Still over a million frames around the heart.
  assert.equal(ZONES.reduce((s, z) => s + z.capacity, 0), 1002 * 1002 - HEART_CELLS - HEART_GLOW_CELLS)
  assert.equal(ZONES.reduce((s, z) => s + z.capacity, 0), 1_003_183)
  assert.deepEqual(ZONES.map((z) => z.capacity), [9_179, 80_000, 270_000, 644_004])
})

test('launch: only the center is open, at the first step', () => {
  const p = pricing(NOTHING_SOLD)
  assert.deepEqual(p.waves.map((w) => w.open), [true, false, false])
  assert.deepEqual(p.zones.map((z) => z.open), [true, true, false, false])
  assert.deepEqual(p.zones.map((z) => z.priceCents), [2900, 299, 199, 149])
  assert.equal(p.zones[0]!.nextPriceCents, 3900)
  assert.equal(p.zones[0]!.leftAtPrice, 1836) // a fifth of 9,179, rounded up
  assert.equal(p.foundersLeft, 1000)
  assert.equal(priceOf(500, 470, p), 2900)
  assert.equal(priceOf(400, 400, p), 299)
  assert.ok(isOpenCell(400, 400, p))
  assert.ok(!isOpenCell(250, 250, p) && !isOpenCell(10, 10, p))
})

test('the price steps up each fifth of a zone', () => {
  const at = (n: number) => zonePrice(pricing({ ...NOTHING_SOLD, 2: n }), 2)
  assert.equal(at(15_999).priceCents, 299)
  assert.equal(at(15_999).leftAtPrice, 1)
  assert.equal(at(16_000).priceCents, 399)
  assert.equal(at(16_000).leftAtPrice, 16_000)
  assert.equal(at(64_000).priceCents, 999)
  assert.equal(at(64_000).nextPriceCents, null)
  assert.equal(at(64_000).leftAtPrice, 16_000) // last step: what is left of the zone
  assert.equal(at(80_000).leftAtPrice, 0)
})

test('waves open from the center out, at half sold', () => {
  const w1 = Math.ceil((9_179 + 80_000) / 2)
  assert.equal(pricing({ 1: 9_179, 2: w1 - 9_179 - 1, 3: 0, 4: 0 }).waves[1]!.open, false)
  const p = pricing({ 1: 9_179, 2: w1 - 9_179, 3: 0, 4: 0 })
  assert.equal(p.waves[1]!.open, true)
  assert.equal(p.waves[2]!.open, false)
  assert.equal(p.waves[1]!.unlockAt, 135_000)
  assert.equal(pricing({ 1: 9_179, 2: 80_000, 3: 135_000, 4: 0 }).waves[2]!.open, true)
  // A wave never opens before the one inside it.
  assert.equal(pricing({ 1: 0, 2: 0, 3: 270_000, 4: 0 }).waves[2]!.open, false)
})

test('the first 1,000 frames are founders', () => {
  assert.ok(isFounder(1) && isFounder(1000))
  assert.ok(!isFounder(1001) && !isFounder(null) && !isFounder(0))
  assert.equal(pricing({ 1: 300, 2: 500, 3: 0, 4: 0 }).foundersLeft, 200)
  assert.equal(pricing({ 1: 900, 2: 500, 3: 0, 4: 0 }).foundersLeft, 0)
})

test('points: only the zone counts, and equals keep the order they got there in', () => {
  assert.deepEqual(ZONE_POINTS, { 1: 100, 2: 10, 3: 5, 4: 3 })
  assert.equal(pointsOf(NOTHING_SOLD), 0)
  assert.equal(pointsOf({ 1: 1, 2: 2, 3: 3, 4: 4 }), 100 + 20 + 15 + 12)
  // The closer to the heart, the more a dollar brings, at the opening prices.
  const perDollar = ZONES.map((z) => ZONE_POINTS[z.id] / z.stepsCents[0]!)
  assert.deepEqual(perDollar, [...perDollar].sort((a, b) => b - a))
  const list = [{ id: 'late', points: 10, reachedAt: 9 }, { id: 'top', points: 100, reachedAt: 12 }, { id: 'early', points: 10, reachedAt: 3 }]
  assert.deepEqual(list.sort(byPoints).map((b) => b.id), ['top', 'early', 'late'])
})
