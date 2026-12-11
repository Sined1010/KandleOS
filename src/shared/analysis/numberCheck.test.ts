import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALLOWED, checkNumbers, parseNumber } from './numberCheck.ts'
import type { Fact } from './facts.ts'

const fact = (id: number, value: number, unit: Fact['unit'] = 'pct'): Fact => ({ id, label: 'f' + id, value, unit, text: '', source: 's', date: '2026-12-10' })
const facts = [fact(1, 1234.5, 'price'), fact(3, 12.34), fact(4, 42.0), fact(5, 63.2, 'ratio'), fact(7, 3.1)]

test('parseNumber reads German and English figures', () => {
  assert.deepEqual(parseNumber('1.234,56', 'de'), { value: 1234.56, decimals: 2 })
  assert.deepEqual(parseNumber('−4,2', 'de'), { value: -4.2, decimals: 1 })
  assert.deepEqual(parseNumber('12', 'de'), { value: 12, decimals: 0 })
  assert.deepEqual(parseNumber('1,234.56', 'en'), { value: 1234.56, decimals: 2 })
})

test('a tagged matching number stays as it is', () => {
  const r = checkNumbers('Plus 12,3 % [3] seit Jahresbeginn.', facts, 'de')
  assert.deepEqual([r.untagged, r.mismatched], [0, 0])
  assert.equal(r.text, 'Plus 12,3 % [3] seit Jahresbeginn.')
})

test('rounding is fine, a wrong value is marked', () => {
  assert.equal(checkNumbers('Plus 12 % [3].', facts, 'de').mismatched, 0)
  const r = checkNumbers('Plus 10 % [3].', facts, 'de')
  assert.equal(r.mismatched, 1)
  assert.match(r.text, /\[3≠\]/)
})

test('an unsigned figure may drop the minus, an opposite sign is marked', () => {
  const down = [fact(2, -4.2)]
  assert.equal(checkNumbers('Rückgang um 4,2 % [2].', down, 'de').mismatched, 0)
  assert.equal(checkNumbers('Minus von −4,2 % [2].', down, 'de').mismatched, 0)
  assert.equal(checkNumbers('Plus von +4,2 % [2].', down, 'de').mismatched, 1)
  assert.equal(checkNumbers('Rendite −12,34 % [3].', facts, 'de').mismatched, 1)
})

test('the value right after an indicator name is checked, only its period is not', () => {
  assert.equal(checkNumbers('Der RSI 85 [5] ist hoch.', facts, 'de').mismatched, 1)
  assert.equal(checkNumbers('MACD 7,77 [5].', facts, 'de').mismatched, 1)
  assert.equal(checkNumbers('Der RSI 72,4 ist hoch.', facts, 'de').untagged, 1)
  const r = checkNumbers('ATR 14 is 3.10 [7], RSI (14) at 63.2 [5], MACD (12, 26, 9) flat.', facts, 'en')
  assert.deepEqual([r.untagged, r.mismatched], [0, 0])
})

test('English decimals at the end of a sentence are checked', () => {
  assert.equal(checkNumbers('It closed at 12.34. Then it fell, up 4.5.', facts, 'en').untagged, 2)
})

test('bold figures and crypto quote units keep their tag', () => {
  const coin = [fact(6, 0.0523, 'price'), fact(8, 1.0, 'price')]
  assert.deepEqual(Object.values(checkNumbers('Rendite **12,3 %** [3].', facts, 'de')).slice(1), [0, 0])
  const r = checkNumbers('Kurs 0,0523 BTC [6], Stablecoin 1,00 USDC [8], ETH 0,1 ETH ohne.', coin, 'de')
  assert.deepEqual([r.untagged, r.mismatched], [1, 0])
  assert.match(r.text, /0,1 ETH \[\?\] ohne/)
})

test('an untagged number is marked after its unit', () => {
  const r = checkNumbers('Der Kurs liegt bei 187,20 USD.', facts, 'de')
  assert.equal(r.untagged, 1)
  assert.equal(r.text, 'Der Kurs liegt bei 187,20 USD [?].')
})

test('periods, dates and lists are not numbers', () => {
  const text = '1. Trend\nDer SMA 200 und der RSI (14) seit dem 3. März 2026, MACD (12, 26, 9), 52-Wochen-Hoch am 2026-11-02, 20 Tage.'
  const r = checkNumbers(text, facts, 'de')
  assert.equal(r.untagged, 0)
  assert.equal(r.text, text)
})

test('names with digits and headings are not numbers', () => {
  assert.equal(checkNumbers('## 2 Risiko\nLaut 8-K und dem S&P 500 im Q3, SMA50.', facts, 'de').untagged, 0)
})

test('an unknown id counts as a mismatch', () => {
  assert.equal(checkNumbers('5 % [99]', facts, 'de').mismatched, 1)
})

test('an English report reads English figures', () => {
  assert.equal(checkNumbers('up 1,234.5 USD [1] since May 3, 2026', facts, 'en').mismatched, 0)
  assert.equal(checkNumbers('a 20-day high', facts, 'en').untagged, 0)
})

test('a realistic paragraph per method has no false marks', () => {
  const cases = [
    ['technical', 'Der RSI (14) liegt bei 63,2 [5] und damit unter der Schwelle von 70; über dem SMA 200 (Abstand 12,3 % [3]).'],
    ['risk', 'Der VaR 95 % für 1 Tag beträgt 3,1 % [7]; laut 8-K vom 3. Dezember gab es eine Meldung.'],
    ['compare', 'Von den 3 Werten lief ETH über 1 Jahr am besten (+42,0 % [4]).']
  ] as const
  for (const [method, text] of cases) {
    const r = checkNumbers(text, facts, 'de', ALLOWED[method])
    assert.deepEqual([method, r.untagged, r.mismatched], [method, 0, 0])
  }
})

test('a quoted headline keeps its numbers', () => {
  const notes = ['Schlagzeile vom 2026-12-09 (Reuters): „Umsatz steigt um 12 %“', 'Headline (AP): „Q4 up 8 %“']
  assert.equal(checkNumbers('Schlagzeile: „Umsatz steigt um 12 %“ und "Q4 up 8 %".', facts, 'de', [], notes).untagged, 0)
})

test('allowed figures still need to match when tagged', () => {
  assert.equal(checkNumbers('Schwelle 70 [3]', facts, 'de', ALLOWED.technical).mismatched, 1)
})

test('an indicator cited with its id keeps its period: "SMA 200 [6]" is no wrong value', () => {
  const sheet = [{ ...fact(6, 119.79, 'price'), label: 'SMA 200' }, { ...fact(8, 24.9, 'ratio'), label: 'RSI 14' }, fact(5, 63.2, 'ratio')]
  const r = checkNumbers('Unter dem SMA 200 [6], RSI 14 [8] bei 24,9 [8]. Der RSI 85 [5] ist hoch.', sheet, 'de')
  assert.deepEqual([r.untagged, r.mismatched], [0, 1])
})

test('a dash between figures is no minus sign', () => {
  const sheet = [fact(14, 114.69, 'price'), fact(15, 136.37, 'price'), fact(19, 92.3, 'price'), fact(17, 138.5, 'price')]
  const r = checkNumbers('Spanne 114,69 [14]-136,37 [15] USDT, Jahr 92,30 [19]-138,50 [17].', sheet, 'de')
  assert.deepEqual([r.untagged, r.mismatched], [0, 0])
})

test('any currency code keeps its id, and a numeric ticker is no figure', () => {
  const sheet = [fact(1, 2345.5, 'price'), fact(2, 21.4, 'price'), fact(3, 312.6, 'price')]
  const r = checkNumbers('Toyota (7203.T) schloss bei 2.345,50 JPY [1], Tencent (0700.HK) bei 21,40 CHF [2], BP bei 312,60 GBp [3]. Kweichow (600519.SS) ruhig.', sheet, 'de')
  assert.deepEqual([r.untagged, r.mismatched], [0, 0])
  assert.equal(checkNumbers('Kurs 2.400,00 JPY [1].', sheet, 'de').mismatched, 1)
})

test('a loss figure stored as positive may be written with a minus', () => {
  const sheet = [{ ...fact(3, 3.1), signless: true }]
  assert.equal(checkNumbers('VaR von −3,1 % [3] und 3,1 % [3].', sheet, 'de').mismatched, 0)
})

test('quotation marks around anything but a headline do not hide a figure', () => {
  assert.equal(checkNumbers('Ziel „250 USD“ erreicht.', facts, 'de', [], ['Schlagzeile: „Umsatz steigt“']).untagged, 1)
})

test('indicator names in compounds and labels keep their periods', () => {
  const r = checkNumbers('Die Bollinger-Bänder (20, 2) und die MACD-Linie (12, 26, 9), MACD(12,26,9), %B (0 = unten, 1 = oben).', facts, 'de')
  assert.equal(r.untagged, 0)
})

test('two ids or an id in brackets keep the figure checked', () => {
  const r = checkNumbers('RSI bei 63,2 [5, 6], Rendite 12,3 % ([3]).', facts, 'de')
  assert.deepEqual([r.untagged, r.mismatched], [0, 0])
  assert.equal(checkNumbers('Kurs 99,0 ([3]).', facts, 'de').mismatched, 1)
})

test('times and German ordinals are no figures, a price in a heading is', () => {
  assert.equal(checkNumbers('Um 15:30 Uhr, am 3. Handelstag.', facts, 'de').untagged, 0)
  assert.equal(checkNumbers('## Kurs fällt um 99 %\n\n## 2. Risiko\n', facts, 'de').untagged, 1)
})

test('a four-digit price with a unit is no year', () => {
  assert.equal(checkNumbers('Kurs 2050 USD, im Jahr 2025.', facts, 'de').untagged, 1)
})

test('the %B label as the sheet writes it is no figure', () => {
  assert.equal(checkNumbers('Bollinger %B (Lage im Band, 0 = unten, 1 = oben) bei 0,26.', facts, 'de').untagged, 1)
  assert.equal(checkNumbers('Bollinger %B (position in the band, 0 = lower, 1 = upper).', facts, 'en').untagged, 0)
})

test('indicator words without a hyphen keep their periods', () => {
  assert.equal(checkNumbers('The Bollinger Bands (20, 2) and the MACD line (12, 26, 9) are flat.', facts, 'en').untagged, 0)
  assert.equal(checkNumbers('Die Bollinger Bänder (20, 2) und die MACD Linie (12, 26, 9).', facts, 'de').untagged, 0)
  assert.equal(checkNumbers('Bollinger (20,2) und MACD (12,26,9).', facts, 'de').untagged, 0)
})

test('a value after an indicator word or in its brackets is still a figure', () => {
  assert.equal(checkNumbers('Der RSI-Wert 85 ist hoch, der SMA-Abstand 25 % groß.', facts, 'de').untagged, 2)
  assert.equal(checkNumbers('Der RSI (63,2) und die MACD-Linie (2,15).', facts, 'de').untagged, 2)
})

test('sub-numbered and bold headings keep their numbering', () => {
  assert.equal(checkNumbers('### 2.1 Momentum\n\n**1. Trend**\n', facts, 'de').untagged, 0)
})

test('in English a figure before a period word at a sentence end is checked', () => {
  assert.equal(checkNumbers('Return was 12. Days later it fell.', facts, 'en').untagged, 1)
})

test('a year before a ticker or a capitals word is no figure', () => {
  assert.equal(checkNumbers('In 2026 AAPL rose, Q3 2025 EPS fell.', facts, 'en').untagged, 0)
})

test('Dollar, Euro and Yen as words keep the id', () => {
  const r = checkNumbers('Kurs 1.234,50 US-Dollar [1], 12,34 Euro [3], 1.234,5 Dollar [1].', facts, 'de')
  assert.deepEqual([r.untagged, r.mismatched], [0, 0])
})

test('only a real piece of a headline is left unchecked', () => {
  const notes = ['Schlagzeile vom 2026-12-09 (AP): „Apple’s sales up 8% to $94.9 billion“']
  assert.equal(checkNumbers('Umsatz „12 %“ höher.', facts, 'de', [], ['Headline: „Umsatz 12 % höher“']).untagged, 1)
  assert.equal(checkNumbers('AP: "Apple\'s sales up 8% to $94.9 billion".', facts, 'en', [], notes).untagged, 0)
})
