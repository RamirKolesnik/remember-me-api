import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canFound, communityTextError, membersToGo, tidyName, touches } from '../src/domain/community.ts'

test('a group can be named once more than 8 people settled round its head', () => {
  assert.equal(canFound(8), false, 'the 3x3 square round the head is not enough')
  assert.equal(canFound(9), true)
  assert.equal(membersToGo(0), 9)
  assert.equal(membersToGo(8), 1)
  assert.equal(membersToGo(30), 0)
})

test('a community name: tidied, short, no links', () => {
  assert.equal(tidyName('  Night   Owls \n'), 'Night Owls')
  assert.equal(communityTextError('', ''), 'name_required')
  assert.equal(communityTextError('x'.repeat(41), ''), 'name_too_long')
  assert.equal(communityTextError('Night Owls', 'y'.repeat(281)), 'about_too_long')
  assert.equal(communityTextError('owls.com', ''), 'links_not_allowed')
  assert.equal(communityTextError('Night Owls', 'see example.org'), 'links_not_allowed')
  assert.equal(communityTextError('Night Owls', 'Up late. Say hi to @owl_mom'), null)
})

test('touching is by a side or a corner, never the cell itself', () => {
  const at = (cx: number, cy: number) => (x: number, y: number) => x === cx && y === cy
  assert.equal(touches(10, 10, at(11, 10)), true)
  assert.equal(touches(10, 10, at(11, 11)), true)
  assert.equal(touches(10, 10, at(12, 10)), false)
  assert.equal(touches(10, 10, at(10, 10)), false)
})
