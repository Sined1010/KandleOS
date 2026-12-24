import test from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../../../shared/i18n.ts'
import { decimal, fixed, formatChange, ipcError, parseDecimal, parsePlainDecimal, parsePriceNear } from './format.ts'

test('parseDecimal grouped reads thousands separators', () => {
  for (const [s, n] of [['10.000', 10000], ['10,000', 10000], ['10 000', 10000], ['1.000', 1000], ['2500', 2500], ['2500,50', 2500.5]] as const)
    assert.equal(parseDecimal(s, true), n, s)
})

test('parseDecimal not grouped rejects thousands look-alikes', () => {
  assert.equal(parseDecimal('1.000', false), null)
  assert.equal(parseDecimal('1,500', false), null)
  assert.equal(parseDecimal('1,5', false), 1.5)
  assert.equal(parseDecimal('0.25', false), 0.25)
  assert.equal(parseDecimal('0', false), 0)
})

test('parseDecimal rejects junk', () => {
  for (const g of [true, false]) for (const s of ['abc', '-1', '1,2,3', '', '1e3']) assert.equal(parseDecimal(s, g), null, s)
})

test('parsePlainDecimal reads decimals, never thousands', () => {
  for (const [s, n] of [['0,857', 0.857], ['1.134', 1.134], [',5', 0.5], ['0.905', 0.905], ['2', 2], ['0', 0]] as const) assert.equal(parsePlainDecimal(s), n, s)
  for (const s of ['1,2,3', 'abc', '', '-1', '1e5']) assert.equal(parsePlainDecimal(s), null, s)
})

test('parsePriceNear reads "65.000" as the price that lies nearer to the current one', () => {
  for (const [s, now, n] of [['65.000', 64250, 65000], ['65,000', 64250, 65000], ['1.250', 1200, 1250], ['1.134', 1.12, 1.134], ['0.857', 0.86, 0.857], ['1.250.000', 1.2e6, 1250000], ['64250.5', 64000, 64250.5], ['64250,5', 64000, 64250.5]] as const)
    assert.equal(parsePriceNear(s, now), n, s)
  for (const s of ['abc', '', '-1', '1,2,3']) assert.equal(parsePriceNear(s, 100), null, s)
})

test('fixed and formatChange write a comma in German, a point in English', () => {
  try {
    setLang('de')
    assert.equal(fixed(194.305, 2), '194,31')
    assert.equal(fixed(-5.2, 1), '-5,2')
    assert.equal(decimal('1.5M'), '1,5M')
    assert.equal(formatChange(-5.72), '-5,72%')
    setLang('en')
    assert.equal(fixed(194.305, 2), '194.31')
    assert.equal(formatChange(1.234), '+1.23%')
  } finally {
    setLang('en')
  }
})

test('ipcError strips the Electron prefix and words the phone link codes', () => {
  setLang('en')
  assert.equal(ipcError(new Error("Error invoking remote method 'x': Error: boom")), 'boom')
  for (const c of ['offline', 'not-paired', 'unknown-op']) assert.equal(ipcError(new Error(c)), 'PC not reachable')
})
