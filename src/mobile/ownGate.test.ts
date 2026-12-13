import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { ownAllowed, resetOwnGate } from './ownGate.ts'

beforeEach(() => resetOwnGate())

test('debug build allows the own way, release does not', async () => {
  assert.equal(await ownAllowed(async () => ({ debug: true })), true)
  resetOwnGate()
  assert.equal(await ownAllowed(async () => ({ debug: false })), false)
})

test('an error or a non-boolean answer means false', async () => {
  assert.equal(await ownAllowed(async () => { throw new Error('no plugin') }), false)
  resetOwnGate()
  assert.equal(await ownAllowed((async () => ({ debug: 'yes' })) as never), false)
})

test('the answer is remembered: a second call does not ask again', async () => {
  let n = 0
  const info = async () => { n++; return { debug: true } }
  await ownAllowed(info)
  assert.equal(await ownAllowed(info), true)
  assert.equal(n, 1)
})
