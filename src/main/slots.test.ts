import test from 'node:test'
import assert from 'node:assert/strict'
import { createSlots, MAX_CONNECTIONS } from './slots.ts'

test('one address gets at most its share; others and freed slots stay usable', () => {
  const s = createSlots(2)
  assert.equal(s.take('10.0.0.9'), true)
  assert.equal(s.take('10.0.0.9'), true)
  assert.equal(s.take('10.0.0.9'), false)
  assert.equal(s.take('10.0.0.2'), true)
  s.give('10.0.0.9')
  assert.equal(s.take('10.0.0.9'), true)
})

test('giving back more than was taken never goes below zero', () => {
  const s = createSlots(1)
  s.give('10.0.0.9')
  assert.equal(s.take('10.0.0.9'), true)
  assert.equal(s.take('10.0.0.9'), false)
})

test('one host with an IPv4 address and many IPv6 ones leaves room for a phone', () => {
  const s = createSlots(4)
  let held = 0
  for (let i = 0; i < 20; i++) {
    if (s.take('::ffff:192.168.0.66')) held++
    // Any number of link-local and own-network addresses can be given to one network card.
    if (s.take(`fe80::${i}%wlan0`)) held++
    if (s.take(`fd00::${i}`)) held++
  }
  assert.equal(held, 8)
  assert.ok(MAX_CONNECTIONS >= held + 4)
  assert.equal(s.take('::ffff:192.168.0.20'), true)
  s.give('fe80::3%wlan0')
  assert.equal(s.take('fd00::99'), true)
})
