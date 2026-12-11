import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang, setLang } from '../i18n.ts'
import { addFact, newSheet, sheetBlock, sourceList } from './facts.ts'

const base = { source: 'Binance', date: '2026-12-10' }

test('ids count from 1', () => {
  const s = newSheet('technical', ['BTCUSDT'], 0, 'en')
  assert.equal(addFact(s, { label: 'a', value: 1, unit: 'ratio', ...base })?.id, 1)
  assert.equal(addFact(s, { label: 'b', value: 2, unit: 'ratio', ...base })?.id, 2)
})

test('NaN becomes a gap, not a fact', () => {
  const s = newSheet('technical', ['BTCUSDT'], 0, 'en')
  assert.equal(addFact(s, { label: 'a', value: NaN, unit: 'pct', ...base }), null)
  assert.equal(addFact(s, { label: 'b', value: Infinity, unit: 'pct', ...base }), null)
  assert.equal(addFact(s, { label: 'c', value: null, unit: 'pct', ...base }), null)
  assert.equal(s.facts.length, 0)
  assert.equal(s.gaps.length, 3)
})

test('German text uses a decimal comma', () => {
  const before = getLang()
  try {
    setLang('de')
    const s = newSheet('risk', ['AAPL'], 0, 'de')
    assert.equal(addFact(s, { label: 'x', value: 12.346, unit: 'pct', ...base })?.text, '12,35 %')
    setLang('en')
    assert.equal(addFact(s, { label: 'x', value: 12.346, unit: 'pct', ...base })?.text, '12.35 %')
    assert.equal(addFact(s, { label: 'p', value: 1234.5, unit: 'price', currency: 'USD', ...base })?.text, '1,234.50 USD')
    assert.equal(addFact(s, { label: 'n', value: 3, unit: 'count', ...base })?.text, '3')
  } finally {
    setLang(before)
  }
})

test('sheetBlock lists facts with ids, notes and gaps', () => {
  const s = newSheet('technical', ['BTCUSDT'], 0, 'en')
  addFact(s, { label: 'RSI 14', value: 63.2, unit: 'ratio', digits: 1, ...base })
  addFact(s, { label: 'gone', value: NaN, unit: 'ratio', ...base })
  s.notes.push('Golden cross on 2026-11-02')
  const block = sheetBlock(s)
  assert.match(block, /^\[1\] RSI 14: 63\.2 \(Binance, 2026-12-10\)/m)
  assert.match(block, /Golden cross/)
  assert.match(block, /gone/)
  assert.match(sourceList(s), /\[1\] RSI 14: 63\.2/)
})
