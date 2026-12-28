import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cellsView, type CellRow } from '../src/routes/wall.ts'

const row = (over: Partial<CellRow>): CellRow => ({
  id: '1', number: 1, x: 10, y: 20, size: 1, name: 'Ann', photo_key: null, country: null, gift_state: null, community: null,
  paid_at: new Date('2026-12-01T10:00:00.900Z'),
  ...over,
})

test('cellsView: frames as columns', () => {
  const a = cellsView('http://api.test/photos/', [
    row({}),
    row({ id: '7', number: 2, x: 30, y: 40, size: 2, name: 'Bo Li', photo_key: 'abc', country: 'DE', gift_state: 'unwrapped', community: '3', paid_at: new Date('2026-12-01T11:00:00Z') }),
    row({ id: '9', paid_at: null }),
  ], [{ id: '3', head_frame: '7', photo_key: null }, { id: '4', head_frame: '9', photo_key: 'own' }])
  assert.deepEqual(a, {
    photoBase: 'http://api.test/photos/',
    id: [1, 7, 9], number: [1, 2, 1], x: [10, 30, 10], y: [20, 40, 20], size: [1, 2, 1], name: ['Ann', 'Bo Li', 'Ann'],
    photo: ['', 'abc', ''], country: ['', 'DE', ''], gift: [0, 2, 0], community: [0, 3, 0],
    communities: [{ id: 3, head: 7, photo: '' }, { id: 4, head: 9, photo: 'own' }],
    // Seconds from the first payment; -1: no time.
    paidBase: Date.parse('2026-12-01T10:00:00Z') / 1000, paid: [0, 3600, -1],
  })
})

test('cellsView: a wrapped gift has no name yet', () => {
  const a = cellsView('http://api.test/photos/', [row({ name: 'Secret', gift_state: 'wrapped' })])
  assert.deepEqual(a.name, [''])
  assert.deepEqual(a.gift, [1])
})
