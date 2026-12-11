import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addFact, newSheet } from './facts.ts'
import { methodGuide, writeMessages } from './prompts.ts'

test('each method has its own guide', () => {
  assert.notEqual(methodGuide('technical'), methodGuide('risk'))
  assert.match(methodGuide('compare'), /window/i)
})

test('writeMessages asks for ids and the report language', () => {
  const s = newSheet('technical', ['BTCUSDT'], 0, 'de')
  addFact(s, { label: 'RSI 14', value: 63.2, unit: 'ratio', digits: 1, source: 'Binance', date: '2026-12-10' })
  const [system, user] = writeMessages(s)
  assert.equal(system.role, 'system')
  assert.match(system.content, /German/)
  assert.match(system.content, /\[n\]/)
  assert.match(system.content, /63,2 \[5\]/)
  assert.equal(user.role, 'user')
  assert.match(user.content, /^\[1\] /m)
  assert.match(writeMessages({ ...s, lang: 'en' })[0].content, /English/)
})
