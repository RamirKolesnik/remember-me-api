import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleError, normalizeHandle } from '../src/domain/profile.ts'

test('handles are typed loosely and stored lowercase without the @', () => {
  assert.equal(normalizeHandle('  @Aziza '), 'aziza')
  assert.equal(normalizeHandle('@@Ramir_K'), 'ramir_k')
})

test('a handle is 3 to 24 letters, digits or underscores', () => {
  assert.equal(handleError('aziza'), null)
  assert.equal(handleError('a_1'), null)
  assert.equal(handleError('ab'), 'handle_too_short')
  assert.equal(handleError('a'.repeat(25)), 'handle_too_long')
  assert.equal(handleError('aziza.draws'), 'handle_chars')
  assert.equal(handleError('azíza'), 'handle_chars')
  assert.equal(handleError('Aziza'), 'handle_chars', 'normalize first')
})

test('handles that read as the site itself are reserved', () => {
  assert.equal(handleError('admin'), 'handle_reserved')
  assert.equal(handleError('thelivingwall'), 'handle_reserved')
  assert.equal(handleError('heart'), 'handle_reserved')
})
