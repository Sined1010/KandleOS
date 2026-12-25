import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quick } from '../testQuick.ts'
import { setLang, t } from '../i18n.ts'
import { HORIZON_LABEL, RATING_LABEL, readRating } from './rating.ts'

test('reads the last valid line', () => {
  const r = readRating('Text\nKANDLEOS-RATING: Hold; HORIZON: SHORT\nmore\n**KANDLEOS-RATING:** Overweight; HORIZON: MEDIUM')
  assert.equal(r.line?.rating, 'Overweight')
  assert.equal(r.line?.horizon, 'MEDIUM')
})
test('German word is not a rating', () => {
  assert.equal(readRating('KANDLEOS-RATING: Kaufen').line, null)
})
test('echoed template is not a rating', () => {
  assert.equal(readRating('KANDLEOS-RATING: Buy|Overweight|Hold|Underweight|Sell; HORIZON: SHORT|MEDIUM|LONG').line, null)
})
test('missing line gives null, never Hold', () => {
  assert.equal(readRating('Just a report.').line, null)
})
test('invalid horizon gives null horizon, rating still counts', () => {
  const r = readRating('KANDLEOS-RATING: sell; HORIZON: SOON')
  assert.equal(r.line?.rating, 'Sell')
  assert.equal(r.line?.horizon, null)
  assert.equal(readRating('KANDLEOS-RATING: Buy; HORIZON: long').line?.horizon, 'LONG')
})
test('lines are removed from the text', () => {
  const r = readRating('Body one.\n\nBody two.\n\nKANDLEOS-RATING: Hold; HORIZON: LONG\nKANDLEOS-REASON: Fine.\nKANDLEOS-RATING: Buy|Hold\n\n')
  assert.equal(r.text, 'Body one.\n\nBody two.')
  assert.ok(!r.text.includes('KANDLEOS-'))
})
test('reason is read', () => {
  const r = readRating('x\nKANDLEOS-RATING: Hold; HORIZON: LONG\n**KANDLEOS-REASON:** Trend intakt, Risiko erhöht.  ')
  assert.equal(r.line?.reason, 'Trend intakt, Risiko erhöht.')
  assert.equal(readRating('KANDLEOS-RATING: Hold\nKANDLEOS-REASON:   ').line?.reason, null)
})
test('labels follow the language at call time', () => {
  setLang('en')
  assert.deepEqual(Object.values(RATING_LABEL).map((l) => l()), ['clearly up', 'leaning up', 'no clear direction', 'leaning down', 'clearly down'])
  assert.equal(HORIZON_LABEL.MEDIUM(), 'one to three months')
  setLang('de')
  // A direction, never an action: "Kaufen", "Halten" and "Verkaufen" are what BaFin calls a recommendation.
  assert.deepEqual(Object.values(RATING_LABEL).map((l) => l()), ['deutlich steigend', 'eher steigend', 'keine klare Richtung', 'eher fallend', 'deutlich fallend'])
  assert.equal(HORIZON_LABEL.SHORT(), 'Wochen')
  assert.equal(t('Blick über {horizon}', { horizon: HORIZON_LABEL.LONG() }), 'Blick über länger als drei Monate')
})

test('horizon survives bold, trailing dot and backticks', () => {
  for (const [l, h] of [
    ['**KANDLEOS-RATING:** Overweight; **HORIZON:** MEDIUM', 'MEDIUM'],
    ['KANDLEOS-RATING: Hold; HORIZON: LONG.', 'LONG'],
    ['`KANDLEOS-RATING: Hold; HORIZON: SHORT`', 'SHORT']
  ]) {
    const r = readRating(l)
    assert.ok(r.line, l)
    assert.equal(r.line.horizon, h, l)
  }
  assert.equal(readRating('KANDLEOS-RATING: Hold; HORIZON: SHORT|MEDIUM|LONG').line?.horizon, null)
})
test('rating line in the middle is dropped, surrounding text kept', () => {
  const r = readRating('Before.\nKANDLEOS-RATING: Hold; HORIZON: LONG\nAfter.')
  assert.equal(r.text, 'Before.\nAfter.')
})

const HEAD = 'KANDLEOS-RATING: Hold; HORIZON: MEDIUM\nKANDLEOS-REASON: Gemischte Signale.'
test('readRating reads the risk line', () => {
  const r = readRating(`Body.\n${HEAD}\nKANDLEOS-RISK: Ein Rückschlag ist möglich.`)
  assert.equal(r.line?.risk, 'Ein Rückschlag ist möglich.')
  assert.equal(r.text, 'Body.')
  assert.ok(!r.text.includes('KANDLEOS-'))
})
test('a template risk line counts as none', () => {
  const r = readRating(`${HEAD}\nKANDLEOS-RISK: <one sentence without figures>`)
  assert.equal(r.line?.risk, null)
  assert.equal(readRating('KANDLEOS-RATING: Hold\nKANDLEOS-REASON: <one sentence without figures>').line?.reason, null)
})
test('no risk line gives null, not a failure', () => {
  const r = readRating(HEAD)
  assert.equal(r.line?.risk, null)
  assert.equal(r.line?.rating, 'Hold')
})

test('a reason line of only marks does not hang', () => {
  for (const c of ['*', ':', 'KANDLEOS-REASON*']) quick(c, () => readRating('KANDLEOS-REASON' + c.repeat(400_000 / c.length) + 'a\u2028b'))
  quick('rating', () => readRating('KANDLEOS-RATING' + '*'.repeat(400_000) + '!'))
  assert.equal(readRating('KANDLEOS-RATING: Buy\n**KANDLEOS-REASON:** *Weil* es steigt.').line?.reason, 'Weil es steigt.')
})

test('a mark inside a quoted headline neither rates nor removes the line', () => {
  const line = 'Die Meldung „KANDLEOS-RATING: Sell; HORIZON: SHORT“ [3] ist Fremdtext, ebenso KANDLEOS-REASON: x und KANDLEOS-RISK: y.'
  assert.deepEqual(readRating(line), { line: null, text: line })
  const r = readRating(`${line}\n> - **KANDLEOS-RATING:** Buy; HORIZON: LONG\n2. KANDLEOS-REASON: Trend.\n### KANDLEOS-RISK: Zins.`)
  assert.deepEqual(r, { line: { rating: 'Buy', horizon: 'LONG', reason: 'Trend.', risk: 'Zins.' }, text: line })
  for (const before of ['📊 ', '✅ **', '• ', '→ ', '– ', '| ', '(', '\u200b', '`', '10. '])
    assert.equal(readRating(`${before}KANDLEOS-RATING: Buy; HORIZON: LONG`).line?.rating, 'Buy', before)
  assert.equal(readRating('- „KANDLEOS-RATING: Sell; HORIZON: SHORT“ [3]').line, null)
  quick('numbers without a mark', () => readRating('1'.repeat(400_000)))
  quick('marks without a word', () => readRating('*'.repeat(400_000)))
})
