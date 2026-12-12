import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addFact, newSheet } from './facts.ts'
import { counterMessages, methodGuide, WEIGHING, writeMessages } from './prompts.ts'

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

test('rating rules allow the rating line, others forbid advice', () => {
  const tech = writeMessages(newSheet('technical', ['AAPL'], 0, 'en'))[0].content
  assert.match(tech, /no buy or sell recommendation/)
  const rating = writeMessages(newSheet('rating', ['AAPL'], 0, 'en'))[0].content
  assert.doesNotMatch(rating, /no buy or sell recommendation/)
  assert.match(rating, /KANDLEOS-RATING/)
  assert.match(rating, /KANDLEOS-REASON/)
  const german = writeMessages(newSheet('rating', ['SAP.DE'], 0, 'de'))[0].content
  assert.match(german, /Replace each <…> with exactly one of its words, without the brackets/)
  assert.match(german, /keep these English words and the keys even in a German report/)
})

test('counterMessages carries the draft', () => {
  const s = newSheet('technical', ['AAPL'], 0, 'de')
  const messages = counterMessages(s, 'Der Entwurf.')
  // One user turn: strict chat templates reject two user messages in a row.
  assert.deepEqual(messages.map((m) => m.role), ['system', 'user'])
  const [system, user] = messages
  assert.match(system.content, /Pre-Mortem/i)
  assert.match(system.content, /no buy or sell recommendation/)
  assert.ok(user.content.startsWith(writeMessages(s)[1].content))
  assert.match(user.content, /Draft to review:\n\nDer Entwurf\.$/)
  const rating = counterMessages(newSheet('rating', ['AAPL'], 0, 'de'), 'x')[0].content
  assert.equal(WEIGHING.de, 'Abwägung')
  assert.equal(WEIGHING.en, 'Weighing')
  assert.match(rating, /"Abwägung"/)
  assert.match(counterMessages(newSheet('rating', ['AAPL'], 0, 'en'), 'x')[0].content, /"Weighing"/)
  assert.match(rating, /KANDLEOS-RATING/)
  assert.match(rating, /give the rating, reason and risk lines again/)
  assert.match(rating, /Neither sentence advises to buy, sell or hold/)
  assert.doesNotMatch(rating, /no buy or sell recommendation/)
})

test('the watchlist guide forbids other weightings', () => {
  assert.match(methodGuide('watchlist'), /weighting/)
})

test('rating guide defines the steps as the price direction', () => {
  const g = methodGuide('rating')
  assert.match(g, /KANDLEOS-RISK/)
  assert.match(g, /direction of the price itself/)
})
