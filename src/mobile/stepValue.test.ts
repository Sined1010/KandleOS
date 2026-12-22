import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stepValue } from './stepValue.ts'

test('a step keeps clean decimals and stays within the limits', () => {
  assert.equal(stepValue(0.2, 1, 0.1), 0.3)
  assert.equal(stepValue(2.4, -1, 0.1), 2.3)
  assert.equal(stepValue(2.25, 1, 0.1), 2.35) // typed values keep their digits
  assert.equal(stepValue(1, -1, 1), 1)
  assert.equal(stepValue(500, 1, 1), 500)
})
