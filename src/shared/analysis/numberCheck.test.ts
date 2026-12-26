import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALLOWED, ALLOWED_WITH_UNIT, checkNumbers, parseNumber } from './numberCheck.ts'
import { addFact, newSheet, type Fact } from './facts.ts'
import { METRICS } from './peers.ts'
import { EN } from '../i18n-en.ts'
import { setLang } from '../i18n.ts'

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

// The model sees only the shown text: 29,845 is shown as "29,85 %", and 29,9 rounds that text (run 20.12., [81≠]).
test('rounding the shown figure is fine, though the stored value rounds the other way', () => {
  for (const lang of ['de', 'en'] as const) {
    setLang(lang)
    const s = newSheet('rating', ['AAPL'], 0, lang)
    const implied = addFact(s, { label: 'Wachstum', value: 29.845045619408637, unit: 'pct', source: 's', date: '2026-12-18' })!
    const price = addFact(s, { label: 'Kurs', value: 1234.565, unit: 'price', currency: 'USD', source: 's', date: '2026-12-18' })!
    setLang('en')
    const [ok, near, wrong, big] = lang === 'de'
      ? ['Wachstum von 29,9 % [1].', 'Wachstum von 29,8 % [1].', 'Wachstum von 30,0 % [1].', 'Kurs 1.234,6 USD [2].']
      : ['growth of 29.9% [1].', 'growth of 29.8% [1].', 'growth of 30.0% [1].', 'price 1,234.6 USD [2].']
    assert.equal(implied.text.replace(',', '.'), '29.85 %', lang)
    for (const text of [ok, near, big]) assert.equal(checkNumbers(text, [implied, price], lang).mismatched, 0, text)
    assert.equal(checkNumbers(wrong, [implied, price], lang).mismatched, 1, wrong)
  }
  // A loss: the rounding holds without a sign or with a minus, a plus stays wrong.
  const loss = { ...fact(1, -29.845045), text: '-29,85 %' }
  for (const text of ['Rückgang um 29,9 % [1].', 'Veränderung -29,9 % [1].']) assert.equal(checkNumbers(text, [loss], 'de').mismatched, 0, text)
  assert.equal(checkNumbers('Veränderung +29,9 % [1].', [loss], 'de').mismatched, 1)
  // More decimals than shown is no rounding of the text: 62,4 shown as "62 %" is not "62,0 %".
  const whole = { ...fact(1, 62.4), text: '62 %' }
  assert.equal(checkNumbers('Wahrscheinlichkeit 62 % [1].', [whole], 'de').mismatched, 0)
  assert.equal(checkNumbers('Wahrscheinlichkeit 62,0 % [1].', [whole], 'de').mismatched, 1)
  // A text that does not read back as the value (space as thousands separator, other language) is ignored.
  const spaced = { ...fact(1, 97123.45, 'price'), text: '97 123,45 USD' }
  assert.equal(checkNumbers('Kurs 97 USD [1].', [spaced], 'de').mismatched, 1)
  assert.equal(checkNumbers('growth of 2985% [1].', [{ ...fact(1, 29.845), text: '29,85 %' }], 'en').mismatched, 1)
})

test('an unsigned figure may drop the minus, an opposite sign is marked', () => {
  const down = [fact(2, -4.2)]
  assert.equal(checkNumbers('Rückgang um 4,2 % [2].', down, 'de').mismatched, 0)
  assert.equal(checkNumbers('Minus von −4,2 % [2].', down, 'de').mismatched, 0)
  assert.equal(checkNumbers('Plus von +4,2 % [2].', down, 'de').mismatched, 1)
  assert.equal(checkNumbers('Rendite −12,34 % [3].', facts, 'de').mismatched, 1)
})

// Qwen run 20.12.: "after 7.39 % over three months [130]" for Merck's −7,39 % read as a gain and passed.
test('a falling return written without a sign needs a direction word in its sentence (DE and EN)', () => {
  const ret = (id: number, value: number): Fact => ({ ...fact(id, value), needsDirection: true })
  const sheet = [ret(129, -1.28), ret(130, -7.39), ret(131, 35.09), fact(27, -17.18)]
  for (const [text, lang] of [
    ['Merck fell 7.39 % over three months [130].', 'en'],
    ['Merck returned −7.39 % over three months [130].', 'en'],
    ['Merck is 7.39 % lower over three months [130].', 'en'],
    ['Merck lost 7.39 % [130] and 1.28 % over one month [129].', 'en'],
    ['Merck returned 35.09 % [131].', 'en'],
    // Not a return: a drawdown is a loss by its name.
    ['The largest drawdown was 17.18 % [27].', 'en'],
    ['Merck verlor 7,39 % in drei Monaten [130].', 'de'],
    ['Merck liegt mit 7,39 % im Minus [130].', 'de'],
    ['Die Rendite von Merck betrug −7,39 % [130].', 'de'],
    ['Merck fiel um 7,39 % [130] und um 1,28 % in einem Monat [129].', 'de'],
    // Found by review: a minus with a space, an abbreviation's dot, the direction after the id, compounds, more verbs.
    ['Merck: – 7,39 % [130].', 'de'],
    ['Merck returned - 7.39 % [130].', 'en'],
    ['Merck fiel bis zum 3. Dezember um 7,39 % [130].', 'de'],
    ['Merck fiel seit dem 10.12. um 7,39 % [130].', 'de'],
    ['Merck verlor ca. 7,39 % [130].', 'de'],
    ['Merck fell approx. 7.39 % [130].', 'en'],
    ['Merck fell vs. peers by 7.39 % [130].', 'en'],
    ['Merck fiel; 7,39 % [130] in drei Monaten.', 'de'],
    ['Merck: 7,39 % [130] im Minus.', 'de'],
    ['Merck is 7.39 % [130] lower over three months.', 'en'],
    ['Merck gab 7,39 % [130] nach.', 'de'],
    [`Merck gab 7,39 % [130] ${'und wieder '.repeat(40)}nach.`, 'de'],
    ['Der Kurs brach um 7,39 % [130] ein.', 'de'],
    // Gemini Neon, 24.12.
    ['während Merck über drei Monate um 7,39 % [130] und Pfizer um 7,39 % [130] nachgaben.', 'de'],
    ['weil Merck um 7,39 % [130] nachgibt.', 'de'],
    ['Merck musste um 7,39 % [130] nachgeben.', 'de'],
    ['Merck mit einem Kursverlust von 7,39 % [130].', 'de'],
    ['Merck mit einem Kursrückgang von 7,39 % [130].', 'de'],
    ['Merck rutschte um 7,39 % [130] ab.', 'de'],
    ['Merck shed 7.39 % [130].', 'en'],
    ['Merck lagged with 7.39 % [130].', 'en'],
    ['Merck had a 7.39 % [130] drawdown.', 'en'],
    ['Merck had a 7.39 % [130] pullback.', 'en'],
    ['Merck ended 7.39 % [130] in the red.', 'en']
  ] as const) assert.equal(checkNumbers(text, sheet, lang).mismatched, 0, text)
  const run = checkNumbers('Set against Merck & Co., whose one-year return is 35.09 % [131] after 7.39 % over three months [130] and 1.28 % over one month [129].', sheet, 'en')
  assert.equal(run.mismatched, 2)
  assert.match(run.text, /\[130≠\].*\[129≠\]/)
  for (const [text, lang] of [
    ['Merck returned 7.39 % over three months [130].', 'en'],
    // A direction word of the sentence before does not count.
    ['Apple fell. Merck returned 7.39 % [130].', 'en'],
    ['Merck legte 7,39 % in drei Monaten zu [130].', 'de'],
    // "Unternehmen" is no "unter".
    ['Das Unternehmen Merck kam auf 7,39 % [130].', 'de'],
    // "gave"/"gab" alone and a year's dot (sentence end) are no direction.
    ['Merck gave investors 7.39 % [130].', 'en'],
    ['Bei Merck gab es 7,39 % [130].', 'de'],
    ['Revenue fell in 2025. Merck returned 7.39 % [130].', 'en']
  ] as const) assert.equal(checkNumbers(text, sheet, lang).mismatched, 1, text)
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
  assert.deepEqual(Object.values(checkNumbers('Rendite **12,3 %** [3].', facts, 'de')).slice(1), [0, 0, 0])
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
  const r = checkNumbers('RSI bei 63,2 [5, 7], Rendite 12,3 % ([3]).', facts, 'de')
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

// Seen in real runs with gpt-oss-20b (11.12.): narrow spaces between digit groups, typographic hyphens, en dash as minus.
test('a narrow or no-break space between digit groups joins a figure, a normal space does not', () => {
  const sheet = [fact(1, 46920.25, 'price'), fact(2, -5634.315887, 'price'), fact(3, -247.832156, 'price')]
  const de = checkNumbers('Kurs **46 920,25 USDT** [1], MACD **–5 634,32** [2], Histogramm **–247 832,16** [3].', sheet, 'de')
  assert.deepEqual([de.untagged, de.mismatched], [0, 1])
  assert.match(de.text, /\[3≠\]/)
  const en = checkNumbers('Close 46 920.25 USDT [1], MACD –5 634.32 [2].', sheet, 'en')
  assert.deepEqual([en.untagged, en.mismatched], [0, 0])
  const plain = checkNumbers('Kurs 46 920,25 USDT [1].', sheet, 'de')
  assert.deepEqual([plain.untagged, plain.mismatched], [1, 1])
})

test('typographic hyphens keep periods, dates and names apart', () => {
  assert.equal(checkNumbers('Die 20‑Tage‑Volatilität, das 52‑Wochen‑Hoch am 2026‑12‑05, ein 1‑Monat‑Wert.', facts, 'de').untagged, 0)
  assert.equal(checkNumbers('The 52‑week high on 2026‑12‑01 and the 20‑day SMA.', facts, 'en').untagged, 0)
})

test('an en dash before a figure is a minus, between figures a dash', () => {
  const down = [fact(3, -14.78)]
  assert.equal(checkNumbers('Abstand –14,78 % [3].', down, 'de').mismatched, 0)
  assert.equal(checkNumbers('Abstand +14,78 % [3].', down, 'de').mismatched, 1)
  assert.equal(checkNumbers('Up –12.34 % [3].', facts, 'en').mismatched, 1)
  const sheet = [fact(14, 114.69, 'price'), fact(15, 136.37, 'price')]
  assert.equal(checkNumbers('Spanne 114,69 [14]–136,37 [15] USDT.', sheet, 'de').mismatched, 0)
})

test('the short name in brackets keeps its period: Relative Strength Index (RSI) 14', () => {
  assert.equal(checkNumbers('Der Relative Strength Index (RSI) 14 liegt bei 63,2 [5], die Average True Range (ATR) 14 auch.', facts, 'de').untagged, 0)
  assert.equal(checkNumbers('The Relative Strength Index (RSI) 14 reads 63.2 [5].', facts, 'en').untagged, 0)
})

test('an id range cites every id in it and is no figure itself', () => {
  const sheet = [fact(9, -134.43, 'price'), fact(10, -140.83, 'price'), fact(11, 6.4, 'price')]
  const r = checkNumbers('The line and signal are –134.43 and –140.83 [9‑10]; 6.40 [9-11].', sheet, 'en')
  assert.deepEqual([r.untagged, r.mismatched], [1, 0])
  assert.equal(checkNumbers('Wert 99,0 [9–10].', sheet, 'de').mismatched, 1)
})

test('ids in a row and an id after a closing bracket keep the figure checked', () => {
  const sheet = [fact(9, 0.645, 'price'), fact(10, 1.75, 'price'), fact(11, -1.1061, 'price'), fact(14, -1.2)]
  const de = checkNumbers('Histogramm **–1,1061** [9][10][11], 7203.T (–1,20 %) [14].', sheet, 'de')
  assert.deepEqual([de.untagged, de.mismatched], [0, 0])
  const en = checkNumbers('Histogram -1.1061 [9] [10], 7203.T (-1.20 %) [14].', sheet, 'en')
  assert.deepEqual([en.untagged, en.mismatched], [0, 1])
  assert.match(en.text, /\[9≠\] \[10\]/)
})

test('the ranks of a ranking table are no figures in a comparison', () => {
  assert.equal(checkNumbers('| Rang | Aktie |\n|---|---|\n| 1 | AAPL |', facts, 'de', ALLOWED.compare).untagged, 0)
})

test('an id the sheet does not have is marked, also without a figure, and counted once', () => {
  const r = checkNumbers('| Schlagzeilen | Keine [14] |\nRSI 63,2 [5].', facts, 'de')
  assert.deepEqual([r.untagged, r.mismatched], [0, 1])
  assert.match(r.text, /Keine \[14≠\]/)
  assert.equal(checkNumbers('5 % [99]', facts, 'de').mismatched, 1)
  assert.equal(checkNumbers('Up 63.2 [5][99], 4,2 % [3, 99].', facts, 'en').mismatched, 2)
})

test('found by review: ranks only in a table, ranges stay short, en dash after a unit, periods only usual ones', () => {
  assert.equal(checkNumbers('AAPL stieg um 1 %.', facts, 'de', ALLOWED.compare).untagged, 1)
  const sheet = [fact(1, 3.1), fact(29, 9.9)]
  assert.equal(checkNumbers('Wert 12,34 % [1-29].', [...sheet, fact(3, 12.34)], 'de').mismatched, 1)
  assert.equal(checkNumbers('Spanne 3,1 %–4,2 % [1].', [fact(1, 4.2)], 'de').mismatched, 0)
  assert.equal(checkNumbers('Der Relative Strength Index (RSI) 85 deutet auf Überkauft.', facts, 'de').untagged, 1)
  assert.equal(checkNumbers('The RSI 14 and SMA 50 [4].', facts, 'en').untagged, 0)
  const notes = ['Schlagzeile vom 2026-12-09 (AP): „Umsatz steigt auf 1\u202F000 Mio.‑Marke“']
  assert.equal(checkNumbers('AP: „Umsatz steigt auf 1\u202F000 Mio.‑Marke“.', facts, 'de', [], notes).untagged, 0)
})

// From the first Claude runs (11.12.): the id a few words after the figure, the RSI scale, a list of periods.
const late = [fact(3, -2.7735870216561653), fact(12, 115.61, 'price'), fact(13, 7.9766933482145435), fact(20, 40.26373972725619)]

test('an id a few words after the figure counts when its value fits', () => {
  const de = checkNumbers('Der Kurs liegt 2,77 % darunter [3]. Er liegt 40,26 % darüber [20].', late, 'de')
  assert.deepEqual([de.untagged, de.mismatched], [0, 0])
  const en = checkNumbers('It stands at 115.61 USDT [12], or 7.98 % of the price [13].', late, 'en')
  assert.deepEqual([en.untagged, en.mismatched], [0, 0])
})

test('a late id does not cover a wrong value, another figure, a new clause or a long gap', () => {
  const wrong = checkNumbers('Der Kurs liegt 5 % darunter [3].', late, 'de')
  assert.deepEqual([wrong.untagged, wrong.mismatched], [1, 0])
  assert.match(wrong.text, /5 % \[\?\] darunter \[3\]/)
  const between = checkNumbers('Er liegt 2,77 % unter 351,17 USD [3].', late, 'de')
  assert.deepEqual([between.untagged, between.mismatched], [1, 1])
  assert.equal(checkNumbers('Er liegt 2,77 %, wie das Blatt zeigt [3].', late, 'de').untagged, 1)
  assert.equal(checkNumbers('Er liegt 3 % und damit klar und deutlich darunter [3].', late, 'de').untagged, 1)
  assert.equal(checkNumbers('Er liegt 2,77 % und damit nach allem was wir bisher so gesehen haben klar darunter [3].', late, 'de').untagged, 1)
  assert.equal(checkNumbers('Er liegt 2,77 % darunter [99].', late, 'de').untagged, 1)
})

// 21.12.: most remaining [?] were right figures with their id 4 to 10 words on. Decimals that fit are hardly chance; whole figures keep 3 words.
test('a figure with decimals takes a fitting id up to 10 words on in the same clause', () => {
  const sheet = [fact(65, 0.6), fact(9, -4.81), { ...fact(12, -17.18), needsDirection: true }]
  const n = (s: string, lang: 'de' | 'en') => { const r = checkNumbers(s, sheet, lang); return [r.untagged, r.mismatched] }
  for (const [text, lang] of [
    ['Das sind 0,60 % mehr als beim letzten Schlusskurs an der Börse [65].', 'de'],
    ['That is 0.60 % away from the last close of the share [65].', 'en'],
    ['Der Kurs liegt 4,81 % unter dem Durchschnitt der letzten Monate [9].', 'de'],
    ['The price is 4.81 % below its slowly falling long-run average [9].', 'en']
  ] as const) assert.deepEqual(n(text, lang), [0, 0], text)
  // A wrong value, another figure or a clause end in between, an unknown id.
  for (const [text, lang] of [
    ['Das sind 0,70 % mehr gegenüber dem letzten Schlusskurs an der Börse [65].', 'de'],
    ['That is 0.70 % away from the last close of the share [65].', 'en'],
    ['Das sind 0,60 %, so steht es im Blatt zum Schlusskurs [65].', 'de'],
    ['That is 0.60 % away. The last close of the share [65] is known.', 'en'],
    ['That is 0.60 % away from the last close of the share [99].', 'en']
  ] as const) assert.equal(n(text, lang)[0], 1, text)
  // Review 21.12.: the id belongs to a second statement or to the value the figure is compared with.
  for (const [text, lang] of [
    ['Die Rendite des freien Cashflows liegt mit 4,81 % über der Rendite der zehnjährigen Staatsanleihe [9].', 'de'],
    ['The free cash flow yield of 4.81 % is higher than the 10-year yield [9].', 'en'],
    ['Der Umsatz wuchs um 4,81 % und der Kurs liegt unter dem Schnitt [9].', 'de'],
    ['Revenue grew 4.81 % while the price stays below its average [9].', 'en'],
    ['The share gained 17.18 % although volatility was lower than before [12].', 'en']
  ] as const) assert.ok(n(text, lang)[0] + n(text, lang)[1] >= 1, text)
  // Review 22.12.: bold, a filler word or another verb let swapped yields through (the figure is the other yield's, [9] the cited one).
  for (const [text, lang] of [
    ['Die Cashflow-Rendite liegt mit **4,81 %** über der Rendite der zehnjährigen Staatsanleihe [9].', 'de'],
    ['Die Cashflow-Rendite liegt mit rund 4,81 % über der Rendite der zehnjährigen Staatsanleihe [9].', 'de'],
    ['Die Cashflow-Rendite beträgt 4,81 % gegenüber der Rendite der zehnjährigen Staatsanleihe [9].', 'de'],
    ['Die Cashflow-Rendite ist **4,81 %** im Vergleich zur Rendite der zehnjährigen Staatsanleihe [9].', 'de'],
    ['Der Umsatz stieg um 4,81 % bei einer Rendite der zehnjährigen Staatsanleihe [9].', 'de'],
    ['The free cash flow yield of about **4.81 %** is higher than the 10-year yield [9].', 'en'],
    ['The free cash flow yield stands at roughly 4.81 % above the yield on the ten-year Treasury [9].', 'en'],
    ['The free cash flow yield is 4.81 % versus the yield on the ten-year Treasury [9].', 'en'],
    ['The free cash flow yield is 4.81 % compared with the yield on the ten-year Treasury [9].', 'en']
  ] as const) assert.equal(n(text, lang)[0], 1, text)
  // A change against an earlier value is one statement, its far id stays right.
  for (const [text, lang] of [
    ['Der Umsatz stieg um 0,60 % gegenüber dem gleichen Quartal des Vorjahres [65].', 'de'],
    ['Der Fehler war 0,60 % kleiner als bei der Annahme eines gleichen Kurses [65].', 'de'],
    ['Revenue rose **0.60 %** compared with the same quarter of last year [65].', 'en']
  ] as const) assert.deepEqual(n(text, lang), [0, 0], text)
  // A falling return still needs its direction, also with a far id.
  assert.deepEqual(n('The share returned 17.18 % over the whole of the last year [12].', 'en'), [0, 1])
})

// Second review 22.12.: the bar for swapped levels hit right sentences about a distance, a change or an error, and missed other spellings.
test('a far id: swapped levels are flagged in every spelling, distances, changes and errors are not', () => {
  const named = (id: number, value: number, label: string, unit: 'pct' | 'price' | 'ratio' = 'pct') => ({ ...fact(id, value), label, unit })
  const sheet = [named(2, 4.25, 'Zins 10 Jahre'), named(3, -17.74, 'Abstand Kurs zum 52-Wochen-Hoch'), named(4, 5.21, 'Price distance to SMA 50'), named(5, 17.4, 'Prognosefehler in Rückblick-Tests, kleiner als bei „Kurs bleibt gleich“ um'), named(6, 1.25, 'Beta zu ^GSPC', 'ratio'), named(7, 289.83, 'SMA 50', 'price'), named(9, 8.31, 'Umsatzwachstum zum Vorjahr'), named(10, 12.7, 'Growth implied by the price')]
  const flags = (s: string, lang: 'de' | 'en') => { const r = checkNumbers(s, sheet, lang); return r.untagged + r.mismatched }
  for (const [text, lang] of [
    ['Die Cashflow-Rendite liegt mit **rund 4,25 %** über der Rendite der zehnjährigen Staatsanleihe [2].', 'de'],
    ['Die Cashflow-Rendite liegt mit nur 4,25 % unter der Rendite der zehnjährigen Staatsanleihe [2].', 'de'],
    ['Die Cashflow-Rendite beträgt derzeit **4,25 %** gegenüber der Rendite der zehnjährigen Staatsanleihe [2].', 'de'],
    ['Der Umsatz stieg um 4,25 % bei einer Rendite der zehnjährigen Staatsanleihe [2].', 'de'],
    ['The free cash flow yield of **about 4.25 %** exceeds the yield on the ten-year Treasury [2].', 'en'],
    ['The free cash flow yield is currently 4.25 % relative to the yield on the ten-year Treasury [2].', 'en'],
    ['The close is $289.83 versus the moving average of the last few months [7].', 'en'],
    ['Revenue growth stands at 12.70 % below the growth the price implies for the future [10].', 'en']
  ] as const) assert.equal(flags(text, lang), 1, text)
  for (const [text, lang] of [
    ['Der Kurs liegt mit **17,74 %** deutlich unter dem Hoch des vergangenen Jahres [3].', 'de'],
    ['The price stands at roughly 5.21 % above its slowly rising average of recent weeks [4].', 'en'],
    ['Der Fehler war 17,4 % kleiner im Vergleich zur Annahme eines gleichen Kurses [5].', 'de'],
    ['Der Prognosefehler ist 17,4 % kleiner als **bei** der Annahme eines gleichen Kurses [5].', 'de'],
    ['Das Beta beträgt 1,25 gegenüber dem breiten amerikanischen Aktienindex [6].', 'de'],
    ['Der Umsatz wuchs um 8,31 % trotz der schwachen Nachfrage im letzten Geschäftsjahr [9].', 'de'],
    ['Revenue was 8.31 % higher compared with the year before [9].', 'en']
  ] as const) assert.equal(flags(text, lang), 0, text)
})

test('a period between the figure and its late id does not block it (SMA direction over 5 trading days)', () => {
  const sheet = [fact(7, -1.26), fact(10, -1.06)]
  for (const [text, lang] of [
    ['Der SMA 50 fiel um −1,26 % über 5 Handelstage [7].', 'de'],
    ['Der SMA 50 fiel um −1,26 % in den letzten 5 Handelstagen [7], der SMA 200 um −1,06 % binnen 5 Tagen [10].', 'de'],
    ['The SMA 50 fell −1.26 % over 5 trading days [7].', 'en'],
    ['The SMA 50 fell −1.26 % over the past 5 trading days [7] and the SMA 200 −1.06 % in 5 days [10].', 'en'],
    ['The SMA 50 moved −1.26 % over 5-day [7].', 'en'],
    // A period in words (Qwen run 20.12.: "0.46 % [?] over five trading days [7]").
    ['The SMA 50 slipped 1.26 % over five trading days [7].', 'en'],
    ['The 2-year rate is 1.06 points higher over twelve months [10].', 'en'],
    ['Der SMA 50 fiel um 1,26 % über fünf Handelstage [7].', 'de'],
    ['Der Zins stieg um 1,06 Punkte in drei Monaten [10].', 'de'],
    ['Der SMA 200 sank um 1,06 % binnen einem Jahr [10].', 'de']
  ] as const) assert.deepEqual([checkNumbers(text, sheet, lang).untagged, checkNumbers(text, sheet, lang).mismatched], [0, 0], text)
  // Still marked: a wrong value, another figure, a long gap, an id the sheet lacks.
  for (const [text, lang] of [
    ['Der SMA 50 fiel um −3 % über 5 Handelstage [7].', 'de'],
    ['Der SMA 50 fiel um −1,26 % auf 40 USD über 5 Handelstage [7].', 'de'],
    ['Der SMA 50 fiel um −1,26 % und damit nach allem was wir bisher so gesehen haben klar über 5 Handelstage [7].', 'de'],
    ['The SMA 50 fell −1.26 % over 5 trading days [99].', 'en'],
    ['The SMA 50 fell −1.26 %, as the sheet shows over 5 trading days [7].', 'en'],
    // Several periods in a row do not stretch the gap.
    ['Der Kurs stieg −1,26 % 5 Tage 10 Tage 20 Tage 50 Tage [7].', 'de'],
    ['The price rose −1.26 % 5 days 10 days 20 days 50 days [7].', 'en']
  ] as const) assert.ok(checkNumbers(text, sheet, lang).untagged >= 1, text)
  // Found by review: the id cites the period itself (the forecast horizon 5), so the figure before it has no source.
  const horizon = [fact(2, 5, 'count'), fact(9, 20, 'count')]
  for (const [text, lang] of [
    ['Der Kurs kann um bis zu 5 % über 5 Handelstage [2] fallen.', 'de'],
    ['The price may move up to 5 % over the 5 trading days [2] horizon.', 'en'],
    ['Der Kurs fiel um 20 % in 20 Tagen [9].', 'de'],
    ['The price may move up to 5 % over the five trading days [2] horizon.', 'en'],
    ['Der Kurs kann um bis zu 5 % über fünf Handelstage [2] fallen.', 'de'],
    ['Der Kurs fiel um 20 % in zwanzig Tagen [9].', 'de']
  ] as const) assert.equal(checkNumbers(text, horizon, lang).untagged, 1, text)
})

test('the RSI scale and a list of periods are no figures, other ranges and lists still are', () => {
  const sheet = [fact(8, 42.8, 'ratio')]
  assert.equal(checkNumbers('Der RSI 14 misst auf einer Skala von 0 bis 100. Er liegt bei 42,8 [8].', sheet, 'de').untagged, 0)
  assert.equal(checkNumbers('It measures on a scale from 0 to 100. It stands at 42.8 [8].', sheet, 'en').untagged, 0)
  assert.equal(checkNumbers('Der MACD misst den Abstand zweier Durchschnitte (12 und 26 Tage).', sheet, 'de').untagged, 0)
  assert.equal(checkNumbers('The MACD compares a 12- and 26-day average.', sheet, 'en').untagged, 0)
  assert.equal(checkNumbers('Die Perioden 12, 26 und 9 Tage sind üblich.', sheet, 'de').untagged, 0)
  assert.equal(checkNumbers('Der Kurs stieg um 12 und 26 Prozent.', sheet, 'de').untagged, 2)
  assert.equal(checkNumbers('Der Kurs stieg von 0 auf 100 USD.', sheet, 'de').untagged, 2)
})

test('found by review: a time phrase, a range with decimals and a bare count are still figures', () => {
  const sheet = [fact(7, 3.1), fact(12, 115.61, 'price')]
  // A price before "20 Tage zuvor" is no period list.
  assert.equal(checkNumbers('Er notierte bei 100, 20 Tage zuvor bei 115,61 USDT [12].', sheet, 'de').untagged, 1)
  assert.equal(checkNumbers('It closed at 100, 20 days after the split.', sheet, 'en').untagged, 1)
  assert.equal(checkNumbers('It traded at 50 and 200 days later at 115.61 USDT [12].', sheet, 'en').untagged, 1)
  // Only the RSI scale itself, never a range with decimals, thousands or a unit.
  assert.equal(checkNumbers('Der Abstand schwankt zwischen 0 und 100,5 %.', sheet, 'de').untagged, 2)
  assert.equal(checkNumbers('The range runs from 0 to 100.45 USD.', sheet, 'en').untagged, 2)
  assert.equal(checkNumbers('Das Volumen stieg von 0 bis 100.000 Aktien.', sheet, 'de').untagged, 2)
  assert.equal(checkNumbers('A gain of 0 to 100 % is possible.', sheet, 'en').untagged, 2)
  assert.equal(checkNumbers('Der RSI misst auf einer Skala zwischen 0 und 100.', sheet, 'de').untagged, 0)
  // A late id covers only a figure with a unit or decimals, and stops at a table border.
  assert.equal(checkNumbers('Rund 3 Analysten sehen Rückgang [7].', sheet, 'de').untagged, 1)
  assert.equal(checkNumbers('| 3,1 % | Abstand [7] |', sheet, 'de').untagged, 1)
})

test('scenario and rating sentences from real reports pass the check', () => {
  const sheet = [fact(2, 80), fact(4, 20, 'ratio'), fact(5, 171.2, 'price'), fact(6, -6.1), fact(7, 1234.5, 'price')]
  const de = 'Im Bär-Szenario nach 20 Handelstagen [4] liegt der Kurs bei 171,20 USD [5], das sind −6,1 % [6].'
  for (const text of [de, 'Das Modell erwartet 80 % [2] der Ausgänge im Band.']) {
    const r = checkNumbers(text, sheet, 'de', ALLOWED.scenarios)
    assert.deepEqual([r.untagged, r.mismatched], [0, 0], text)
  }
  const en = checkNumbers('The base case after 5 trading days is 1,234.50 USD [7].', sheet, 'en', ALLOWED.scenarios)
  assert.deepEqual([en.untagged, en.mismatched], [0, 0])
  // 80 is no fixed figure of these methods: without an id it stands out.
  for (const allowed of [ALLOWED.scenarios, ALLOWED.rating]) {
    const r = checkNumbers('In 80 % of backtests the close stayed inside the band.', sheet, 'en', allowed)
    assert.deepEqual([r.untagged, r.mismatched], [1, 0])
  }
})

test('a numbered scenario of the pre-mortem is a name, a figure after it still needs its id', () => {
  // Claude counter-review ASML.AS, 14.12.: "Scenario 2" and "Scenario 3" got [?], "Scenario 1" passed only as an allowed 1.
  const sheet = [fact(5, -10.35), fact(45, -21.57)]
  for (const [text, lang] of [
    ['**Scenario 2: the sector dragged ASML down.** Peer AMAT fell -21.57 % [45].', 'en'],
    ['### Scenario 3: the shares rebounded sharply', 'en'],
    ['**Szenario 2: Der Sektor zog ASML mit.** AMAT fiel um −21,57 % [45].', 'de'],
    ['Szenario 3 – die Aktie erholte sich, obwohl sie −10,35 % [5] unter dem SMA 50 lag.', 'de'],
    ['**Scenario 2** (bear case) is the more likely one.', 'en'],
    ['Wir halten Szenario 2.', 'de']
  ] as const) {
    const r = checkNumbers(text, sheet, lang, ALLOWED.rating)
    assert.deepEqual([r.untagged, r.mismatched], [0, 0], text)
  }
  // Only a single digit before a heading's colon, bold end, dash or clause end: a value with decimals, a unit or a count
  // right after "scenario" is still checked (digits outside ALLOWED.rating, so the old rules would mark them too).
  for (const [text, lang] of [
    ['Scenario 2: the price falls 8 % in a month.', 'en'],
    ['Im Szenario 2,5 % tiefer.', 'de'],
    ['Szenario 8 % Verlust.', 'de'],
    ['Scenario 12 is the worst.', 'en'],
    ['Im Szenario 7 € Kursziel.', 'de'],
    ['In the bear scenario 3 analysts cut their target.', 'en'],
    ['Im Szenario 2 Mrd. USD Umsatzverlust.', 'de']
  ] as const) {
    assert.deepEqual(checkNumbers(text, sheet, lang, ALLOWED.rating).untagged, 1, text)
  }
})

test('balance-sheet check sentences: scores with their ids, the F-Score out of 8 or 9 points, periods', () => {
  const sheet = [fact(3, -2.48, 'ratio'), fact(4, 7, 'count'), { ...fact(5, 8, 'count'), label: 'Piotroski F-Score: prüfbare Punkte' }, fact(6, 6, 'count')]
  const pass: [string, 'de' | 'en'][] = [
    ['Der M-Score liegt bei −2,48 [3].', 'de'],
    ['The M-Score is −2.48 [3].', 'en'],
    ['Der F-Score erreicht 7 von 9 Punkten [4].', 'de'],
    ['The F-Score reaches 7 of 9 points [4].', 'en'],
    ['The F-Score reaches 7 out of 9 points [4].', 'en'],
    ['Der F-Score liegt bei 6 von 8 prüfbaren Punkten [6].', 'de'],
    ['The F-Score is 6 of 8 testable points [6].', 'en'],
    ['Der F-Score liegt bei 6 [6] von 8 [5] prüfbaren Punkten.', 'de'],
    ['Die Kurse nach 60 Handelstagen zählen.', 'de'],
    ['Prices after 120 trading days count.', 'en']
  ]
  for (const [text, lang] of pass) {
    const r = checkNumbers(text, sheet, lang, ALLOWED.balance)
    assert.deepEqual([r.untagged, r.mismatched], [0, 0], text)
  }
  // The id must fit the score (also 8 and 9, the totals); only the total right after "von"/"of" is exempt.
  const marked: [string, 'de' | 'en', number][] = [
    ['Der F-Score erreicht 5 von 9 Punkten [4].', 'de', 1],
    ['Der F-Score erreicht 8 von 9 Punkten [4].', 'de', 1],
    ['The F-Score reaches 8 of 9 points [4].', 'en', 1],
    ['The F-Score reaches 9 of 9 points [4].', 'en', 1],
    ['Der F-Score liegt bei 9 [4].', 'de', 0],
    ['The F-Score is 9 [4].', 'en', 0],
    ['Der F-Score liegt bei 9.', 'de', 1],
    ['The F-Score is 9.', 'en', 1],
    ['The F-Score reaches 7 of 10 points [4].', 'en', 2]
  ]
  for (const [text, lang, untagged] of marked) {
    const r = checkNumbers(text, sheet, lang, ALLOWED.balance)
    assert.ok(r.untagged + r.mismatched >= 1, text)
    assert.equal(r.untagged, untagged, text)
  }
  assert.deepEqual(ALLOWED.balance, [])
  assert.deepEqual(ALLOWED.valuation, [])
})

test('the F-Score in its common wordings passes, only next to its id or the points word', () => {
  const score = (id: number, value: number, label = 'Piotroski F-Score'): Fact => ({ ...fact(id, value, 'count'), label })
  const sheet = [fact(3, -2.48, 'ratio'), score(4, 7), score(5, 8, 'Piotroski F-Score: prüfbare Punkte'), fact(6, 7, 'count')]
  const pass: [string, 'de' | 'en'][] = [
    ['Der F-Score erreicht 7 von 9 möglichen Punkten [4].', 'de'],
    ['Der F-Score erreicht 7 von möglichen 9 Punkten [4].', 'de'],
    ['The F-Score reaches 7 out of a possible 9 points [4].', 'en'],
    ['The F-Score reaches 7 out of a possible 9 [4].', 'en'],
    ['The F-Score reaches 7 of 9 possible points [4].', 'en'],
    ['Der F-Score liegt bei 7 [4] von 9.', 'de'],
    ['Der F-Score liegt bei 7 [4] von 9 möglichen Punkten.', 'de'],
    ['The F-Score is 7 [4] out of 9.', 'en'],
    ['The F-Score is 7 [4] out of a possible 9.', 'en'],
    ['Der F-Score liegt bei 7 von 9 [4].', 'de'],
    ['The F-Score is 7 of 9 [4].', 'en'],
    ['Der F-Score liegt bei 7/9 [4].', 'de'],
    ['The F-Score is 7/9 [4].', 'en'],
    ['The F-Score is 7 / 9 points [4].', 'en'],
    // The total's own id is still checked.
    ['Der F-Score liegt bei 7 [4] von 8 [5] prüfbaren Punkten.', 'de'],
    ['The F-Score is 7 [4] of 8 [5] testable points.', 'en']
  ]
  for (const allowed of [ALLOWED.balance, ALLOWED.rating]) {
    for (const [text, lang] of pass) {
      const r = checkNumbers(text, sheet, lang, allowed)
      assert.deepEqual([r.untagged, r.mismatched, r.text], [0, 0, text], text)
    }
  }
  // Not next to a score: the id cites no F-Score, the score does not fit, no id at all, another total.
  const marked: [string, 'de' | 'en'][] = [
    ['Der Wert liegt bei 7 [6] von 9.', 'de'],
    ['The value is 7 [6] out of 9.', 'en'],
    ['Der Wert liegt bei 7 von 9 [6].', 'de'],
    ['The value is 7/9 [6].', 'en'],
    ['Der F-Score liegt bei 8 [4] von 9.', 'de'],
    ['The F-Score is 8 [4] out of a possible 9.', 'en'],
    ['Der F-Score liegt bei 6 von 9 [4].', 'de'],
    ['The F-Score is 6/9 [4].', 'en'],
    ['Der F-Score liegt bei 7/9.', 'de'],
    ['The F-Score is 7/9.', 'en'],
    ['Der F-Score liegt bei 12/9 [4].', 'de'],
    ['The F-Score reaches 7 of 10 [4].', 'en'],
    ['Der Wert liegt bei −2,48 [3] von 9.', 'de'],
    // A wrong id on the total, and the testable count is no score.
    ['Der F-Score liegt bei 7 [4] von 9 [5].', 'de'],
    ['The F-Score is 7 [4] out of 9 [5].', 'en'],
    ['Der F-Score liegt bei 8 von 8 [5] prüfbaren Punkten.', 'de'],
    ['The F-Score is 8 of 8 [5] testable points.', 'en'],
    ['The F-Score is 8/8 [5].', 'en']
  ]
  for (const [text, lang] of marked) {
    const r = checkNumbers(text, sheet, lang, ALLOWED.balance)
    assert.ok(r.untagged + r.mismatched >= 1, `${text} ${r.text}`)
  }
  assert.deepEqual(ALLOWED.balance, [])
  assert.deepEqual(ALLOWED.valuation, [])
})

test('the market cap in billions, as models write it', () => {
  const sheet = [fact(1, 3120.45, 'ratio')]
  const pass: [string, 'de' | 'en'][] = [
    ['Der Börsenwert liegt bei 3.120,45 Mrd. USD [1].', 'de'],
    ['Der Börsenwert liegt bei 3.120 Mrd. USD [1].', 'de'],
    ['Der Börsenwert liegt bei 3.120 Milliarden USD [1].', 'de'],
    ['The market cap is 3,120.45 billion USD [1].', 'en']
  ]
  // Models also write a no-break or a narrow no-break space around the unit; the report keeps it.
  for (const space of ['\u00A0', '\u202F']) {
    pass.push([`Der Börsenwert liegt bei 3.120,45${space}Mrd.${space}USD [1].`, 'de'], [`Der Börsenwert liegt bei 3.120 Mrd.${space}€ [1].`, 'de'])
    pass.push([`The market cap is 3,120.45${space}billion${space}USD [1].`, 'en'])
    assert.equal(checkNumbers(`Der Börsenwert liegt bei 2.900 Mrd.${space}USD [1].`, sheet, 'de', ALLOWED.balance).text, `Der Börsenwert liegt bei 2.900 [?] Mrd.${space}USD [1].`)
  }
  for (const [text, lang] of pass) {
    const r = checkNumbers(text, sheet, lang, ALLOWED.balance)
    assert.deepEqual([r.untagged, r.mismatched, r.text], [0, 0, text], text)
  }
  // The id must still fit, and a sentence ending in "Mrd." keeps its clause end.
  assert.equal(checkNumbers('Der Börsenwert liegt bei 2.900 Mrd. USD [1].', sheet, 'de', ALLOWED.balance).untagged, 1)
  assert.equal(checkNumbers('Er liegt bei 3.120 Mrd. Danach [1] kommt nichts.', sheet, 'de', ALLOWED.balance).untagged, 1)
})

test('an F-Score out of its total without an id is untagged, also where 1 and 5 are allowed figures (rating)', () => {
  const sheet = [fact(4, 7, 'count'), { ...fact(5, 8, 'count'), label: 'Piotroski F-Score: prüfbare Punkte' }]
  const wrong: [string, 'de' | 'en'][] = [
    ['Der F-Score liegt bei 5 von 9 Punkten.', 'de'],
    ['Der F-Score liegt bei 1 von 8 prüfbaren Punkten.', 'de'],
    ['The F-Score is 1 out of 9 points.', 'en'],
    ['The F-Score is 5 of 8 testable points.', 'en'],
    ['Der F-Score liegt bei 7 von 9 Punkten.', 'de'],
    ['The F-Score is 7 of 9 points.', 'en']
  ]
  for (const allowed of [ALLOWED.rating, ALLOWED.balance]) {
    for (const [text, lang] of wrong) {
      const r = checkNumbers(text, sheet, lang, allowed)
      assert.deepEqual([r.untagged, r.mismatched], [1, 0], `${text} ${r.text}`)
    }
    for (const [text, lang] of [['Der F-Score liegt bei 7 von 9 Punkten [4].', 'de'], ['The F-Score is 7 out of 9 points [4].', 'en']] as const) {
      const r = checkNumbers(text, sheet, lang, allowed)
      assert.deepEqual([r.untagged, r.mismatched], [0, 0], text)
    }
  }
})

test('form names 20-F and 40-F are names, not figures', () => {
  for (const [text, lang] of [['laut 20-F vom 2026-03-05 [3]', 'de'], ['per the 40-F filed 2026-03-05 [3]', 'en']] as const) {
    const r = checkNumbers(text, facts, lang)
    assert.deepEqual([r.untagged, r.mismatched, r.text], [0, 0, text], text)
  }
})

test('a bare score figure needs its id even when the figure is in ALLOWED', () => {
  const sheet = [{ ...fact(4, 5, 'count'), label: 'Piotroski F-Score' }]
  const bare: [string, 'de' | 'en'][] = [
    ['Der F-Score liegt bei 5.', 'de'],
    ['The F-Score is 5.', 'en'],
    ['Der Altman Z-Score liegt bei 5.', 'de'],
    ['The Piotroski score is 5.', 'en']
  ]
  for (const [text, lang] of bare) {
    const r = checkNumbers(text, sheet, lang, ALLOWED.rating)
    assert.deepEqual([r.untagged, r.mismatched], [1, 0], text)
  }
  assert.equal(checkNumbers('Der F-Score liegt bei 5 [4].', sheet, 'de', ALLOWED.rating).untagged, 0)
  assert.equal(checkNumbers('The F-Score is 5 [4].', sheet, 'en', ALLOWED.rating).untagged, 0)
  // Horizons and other allowed figures away from a score name stay exempt.
  assert.equal(checkNumbers('Der F-Score ist gut. Das Risiko 5 Tage später: 95 %.', sheet, 'de', ALLOWED.rating).untagged, 0)
  assert.equal(checkNumbers('Nach 5 Tagen und 20 trading days.', sheet, 'de', ALLOWED.rating).untagged, 0)
  assert.equal(checkNumbers('After 5 days and 20 trading days.', sheet, 'en', ALLOWED.rating).untagged, 0)
})

test("the total next to a score id must be the sheet's total", () => {
  const score = { ...fact(4, 7, 'count'), label: 'Piotroski F-Score' }
  const total = (label: string) => ({ ...fact(5, 8, 'count'), label })
  for (const [text, lang, label] of [
    ['Der F-Score liegt bei 7 von 8 [4].', 'de', 'Piotroski F-Score: prüfbare Punkte'],
    ['The F-Score is 7 out of 8 [4].', 'en', 'Piotroski F-Score: testable points']
  ] as const) {
    const without = checkNumbers(text, [score], lang, ALLOWED.rating)
    assert.equal(without.untagged + without.mismatched, 1, text)
    assert.match(without.text, /8 \[4≠\]/, text)
    const withFact = checkNumbers(text, [score, total(label)], lang, ALLOWED.rating)
    assert.deepEqual([withFact.untagged, withFact.mismatched], [0, 0], text)
  }
  for (const [text, lang] of [['Der F-Score liegt bei 7 von 9 [4].', 'de'], ['The F-Score is 7 out of 9 [4].', 'en']] as const) {
    { const r = checkNumbers(text, [score], lang, ALLOWED.rating); assert.deepEqual([r.untagged, r.mismatched], [0, 0], text) }
  }
})

test('every score name: bare figure marked, with id not, in German and English', () => {
  const sheet = [fact(4, 5, 'count'), fact(8, 2.1)]
  const names = ['F-Score', 'Z-Score', 'M-Score', 'Piotroski', 'Altman', 'Beneish', 'Z′', "Z''"]
  for (const n of names) {
    for (const [lang, bare, tagged] of [
      ['de', `Der ${n} liegt bei 5.`, `Der ${n} liegt bei 5 [4].`],
      ['en', `The ${n} is 5.`, `The ${n} is 5 [4].`]
    ] as const) {
      const a = checkNumbers(bare, sheet, lang, ALLOWED.rating)
      assert.deepEqual([a.untagged, a.mismatched], [1, 0], bare)
      const b = checkNumbers(tagged, sheet, lang, ALLOWED.rating)
      assert.deepEqual([b.untagged, b.mismatched], [0, 0], tagged)
    }
  }
  // Colon, bold marks, bullets and table cells between the name and the figure.
  for (const [text, lang] of [
    ['- Piotroski F-Score: 5', 'de'],
    ['Der F-Score: 5.', 'de'],
    ['The F-Score: 5.', 'en'],
    ['- **Piotroski F-Score:** 5', 'en'],
    ['| F-Score | 5 |', 'de'],
    ['| F-Score | 5 |', 'en']
  ] as const) {
    const r = checkNumbers(text, sheet, lang, ALLOWED.rating)
    assert.deepEqual([r.untagged, r.mismatched], [1, 0], text)
  }
  // Not a score: a name that merely ends in z, a lower-case statistical z-score, a figure in another cell.
  for (const [text, lang] of [
    ['Mondelez’ VaR bei 95 % liegt bei 2,1 % [8].', 'de'],
    ['Mondelez’ VaR at 95 % is 2.1 % [8].', 'en'],
    ['The z-score at the 95 % level is high.', 'en'],
    ['| F-Score | 7 [9] | RSI | 70 |', 'en']
  ] as const) {
    const r = checkNumbers(text, [...sheet, fact(9, 7, 'count')], lang, ALLOWED.risk.concat(70))
    assert.equal(r.untagged, 0, text)
  }
})

// [2] place 1 of 5 and [12] place 7 of 9, built as the sheet builds them; [11] is an ordinary figure, [4] the F-Score.
const rankFacts = (lang: 'de' | 'en'): Fact[] => {
  setLang(lang)
  const s = newSheet('rating', ['AAPL'], 0, lang)
  const base = { label: 'KGV, Platz', unit: 'count', source: 's', date: '2026-12-14' } as const
  const first = addFact(s, { ...base, value: 1, total: 5, part: lang === 'de' ? 'oberes Viertel' : EN['oberes Viertel'] })
  const seventh = addFact(s, { ...base, value: 7, total: 9, part: lang === 'de' ? 'mittlere Hälfte' : EN['mittlere Hälfte'] })
  setLang('en')
  return [{ ...first!, id: 2 }, { ...seventh!, id: 12 }, fact(11, 28.4, 'ratio'), { ...fact(4, 7, 'count'), label: 'Piotroski F-Score' }, fact(13, 7.9), fact(15, 8, 'count'), fact(16, 5.5)]
}
const RANKS = { de: rankFacts('de'), en: rankFacts('en') }
const marks = (text: string, lang: 'de' | 'en', allowed: readonly number[] = ALLOWED.rating) => {
  const r = checkNumbers(text, RANKS[lang], lang, allowed)
  return [r.untagged, r.mismatched]
}

test('a rank with the id of its fact passes', () => {
  for (const text of [
    'Platz 7 von 9 [12].',
    'Platz 7 [12] von 9.',
    'Platz 7 [12] von 9 Firmen.',
    'auf Platz 7 von insgesamt 9 Firmen [12].',
    'auf dem 7. Platz von 9 [12].',
    'Rang 7 unter 9 Firmen [12].',
    'Rang 7 unter ihren 9 Vergleichsfirmen [12].',
    'Platz 7 unter seinen 9 Konkurrenten [12].',
    'Platz 7 (von 9) [12].',
    'Platz 7 [12] (von 9).',
    'Platz 7 von den 9 Firmen ([12]).',
    'Platz 7/9 [12].',
    '**Platz 7 von 9** [12]',
    '**7 von 9** [12] beim KGV',
    'Platz **7** von **9** [12]',
    '| KGV | 28,4 [11] | 7 von 9 [12] |',
    'Platz 7 [12].',
    'Platz 7 [12] von 9 beim KGV [11].',
    'Platz 7 von 9 [12], zuvor 28,4 [11].',
    'Platz 7 von 9 [12] und Platz 1 von 5 [2].',
    'Platz 7 von 9 [11, 12].',
    `Platz ${RANKS.de[0].text} [2].`,
    `${RANKS.de[0].text} [2].`,
    `KGV, Platz (höchster Wert zuerst): ${RANKS.de[1].text} [12]`,
    'Platz 1 von 5 (oberes Viertel) [2].',
    'Platz 1 von 5 (oberes Viertel [2]).',
    'Platz 1 von 5 – oberes Viertel [2].',
    'Platz 1 von 5 Firmen, oberes Viertel [2].',
    'Platz 1 von 5 im oberen Viertel [2].',
    'Platz 7 von 9 in der mittleren Hälfte [12].'
  ])
    assert.deepEqual(marks(text, 'de'), [0, 0], text)
  for (const text of [
    'rank 7 of 9 [12].',
    '7th of 9 [12].',
    'It ranks 7th out of 9 companies [12].',
    'rank 7 [12] of 9.',
    'in 7th place among the 9 companies [12].',
    'ranked 7th [12].',
    'Ranked 7th among its 9 peers [12].',
    `rank ${RANKS.en[0].text} [2].`,
    `${RANKS.en[0].text} [2].`,
    `PE, rank (highest value first): ${RANKS.en[1].text} [12]`,
    'rank 1 of 5 (top quarter) [2].',
    'Rank 1 of 5 companies, in the top quarter [2].'
  ])
    assert.deepEqual(marks(text, 'en'), [0, 0], text)
  for (const [part, en] of [['unteres Viertel', 'bottom quarter'], ['mittlere Hälfte', 'middle half'], ['oberes Viertel', 'top quarter']] as const) {
    assert.equal(EN[part], en)
    assert.deepEqual([marks(`1 von 5, ${part} [2]`, 'de'), marks(`1 of 5, ${en} [2]`, 'en')], [[0, 0], [0, 0]], part)
  }
})

test('a rank with a wrong figure or a wrong id gets exactly one mark, at the id', () => {
  for (const [text, lang] of [
    ['Platz 6 von 9 [12].', 'de'],
    ['Platz 7 von 10 [12].', 'de'],
    ['Platz 7 [12] von 10.', 'de'],
    ['Platz 6 [12] von 9.', 'de'],
    ['Platz 9 [12].', 'de'],
    ['Platz 9 von 7 [12].', 'de'],
    ['7 von 90 [12].', 'de'],
    ['17 von 9 [12].', 'de'],
    ['| 6 von 9 [12] |', 'de'],
    ['**6 von 9** [12]', 'de'],
    ['auf dem 6. Platz von 9 [12].', 'de'],
    ['Platz 7 von 9 [2].', 'de'],
    ['Platz 7 von 9 [11].', 'de'],
    ['Platz 7 [11] von 9.', 'de'],
    ['Platz 28 [11].', 'de'],
    ['Platz 7 von 9 Firmen [99].', 'de'],
    ['Platz 7 von 9 [12, 99].', 'de'],
    ['Platz 1 von 6 (oberes Viertel) [2].', 'de'],
    ['2 von 5, oberes Viertel [2].', 'de'],
    ['Platz 1 von 5, oberes Viertel [12].', 'de'],
    ['Platz 1 von 5 (oberes Viertel) [99].', 'de'],
    ['6th of 9 [12].', 'en'],
    ['ranked 6th [12].', 'en'],
    ['It is 6th [12].', 'en'],
    ['rank 2 of 5, top quarter [2].', 'en'],
    ['1 of 6, top quarter [2].', 'en'],
    ['rank 1 of 5 (top quarter) [12].', 'en']
  ] as const) {
    assert.deepEqual(marks(text, lang), [0, 1], text)
    assert.match(checkNumbers(text, RANKS[lang], lang).text, /\d≠\]/, text)
  }
})

test('a rank without an id gets one mark, also where its figures are allowed', () => {
  for (const [text, want, lang] of [
    ['Platz 1 von 5.', 'Platz 1 von 5 [?].', 'de'],
    ['Platz 1.', 'Platz 1 [?].', 'de'],
    ['Platz 7 von 9 Firmen.', 'Platz 7 von 9 [?] Firmen.', 'de'],
    ['Platz 1 von 5, oberes Viertel.', 'Platz 1 von 5 [?], oberes Viertel.', 'de'],
    ['auf dem 1. Platz von 5 Firmen.', 'auf dem 1. Platz von 5 [?] Firmen.', 'de'],
    ['auf dem 1. Platz.', 'auf dem 1. Platz [?].', 'de'],
    ['KGV, Platz (höchster Wert zuerst): 1 von 5', 'KGV, Platz (höchster Wert zuerst): 1 von 5 [?]', 'de'],
    ['| **Rang** | 1 von 5 |', '| **Rang** | 1 von 5 [?] |', 'de'],
    ['1. Platz 1 von 5 beim KGV', '1. Platz 1 von 5 [?] beim KGV', 'de'],
    ['place 1 of 5.', 'place 1 of 5 [?].', 'en'],
    ['It ranks 1st of 5.', 'It ranks 1st of 5 [?].', 'en'],
    ['the 1st of 5 companies', 'the 1st of 5 [?] companies', 'en'],
    ['in 1st place', 'in 1st place [?]', 'en'],
    ['It ranks 7th.', 'It ranks 7th [?].', 'en'],
    ['It is ranked 1st by margin.', 'It is ranked 1st [?] by margin.', 'en'],
    ['Cheap, ranking 1 of 5 on the PE.', 'Cheap, ranking 1 of 5 [?] on the PE.', 'en'],
    ['It is 1st of 5 this year.', 'It is 1st of 5 [?] this year.', 'en'],
    // The id of the next sentence is not the rank's.
    ['Die Firma liegt auf Platz 1. Die Marge [16] steigt.', 'Die Firma liegt auf Platz 1 [?]. Die Marge [16] steigt.', 'de'],
    ['Platz 7. Das KGV [12] ist hoch.', 'Platz 7 [?]. Das KGV [12] ist hoch.', 'de'],
    ['It ranks 1. The margin [16] rises.', 'It ranks 1 [?]. The margin [16] rises.', 'en'],
    ['It ranks 7. The PE [12] is high.', 'It ranks 7 [?]. The PE [12] is high.', 'en']
  ] as const) {
    const r = checkNumbers(text, RANKS[lang], lang, ALLOWED.rating)
    assert.deepEqual([r.text, r.untagged, r.mismatched], [want, 1, 0])
  }
  assert.deepEqual(marks('Platz 2 im Vergleich.', 'de', ALLOWED.compare), [1, 0])
})

test('on a sheet without a rank fact, ranks are read as before: a comparison gives its orders without ids', () => {
  const plain = [fact(11, 28.4, 'ratio')]
  for (const [text, want, lang, allowed] of [
    ['Platz 2 im Vergleich.', 'Platz 2 im Vergleich.', 'de', ALLOWED.compare],
    ['rank 2 of 4.', 'rank 2 of 4.', 'en', ALLOWED.compare],
    ['It ranks 6th [11].', 'It ranks 6th [11].', 'en', ALLOWED.compare],
    ['Platz 1 von 5.', 'Platz 1 von 5.', 'de', ALLOWED.rating],
    ['auf dem 1. Platz von 5 Firmen.', 'auf dem 1. Platz von 5 Firmen.', 'de', ALLOWED.rating],
    ['the 1st of 5 companies', 'the 1st of 5 companies', 'en', ALLOWED.rating],
    ['Platz 28 [11].', 'Platz 28 [11].', 'de', ALLOWED.rating],
    ['Platz 2 [11].', 'Platz 2 [11≠].', 'de', ALLOWED.compare],
    ['Platz 7 von 9 Firmen.', 'Platz 7 [?] von 9 [?] Firmen.', 'de', ALLOWED.compare],
    ['Platz 7 von 9 [11].', 'Platz 7 [?] von 9 [11≠].', 'de', ALLOWED.rating]
  ] as const)
    assert.equal(checkNumbers(text, plain, lang, allowed).text, want)
  for (const [text, lang] of [['Platz 2 im Vergleich.', 'de'], ['rank 2 of 4.', 'en'], ['Platz 1 von 5.', 'de'], ['auf dem 1. Platz von 5 Firmen.', 'de'], ['the 1st of 5 companies', 'en'], ['Platz 7 von 9 Firmen.', 'de']] as const)
    assert.deepEqual(marks(text, lang, ALLOWED.compare), [1, 0], text)
})

// Sentences of real reports; each [n] there is the place's own fact.
const REAL: [text: string, lang: 'de' | 'en', place: number, total: number, id: number, other?: Fact][] = [
  ['- Im Ranking steht Apple an **Platz 4 von 5**, also in der mittleren Hälfte des Bereichs [8].', 'de', 4, 5, 8],
  ['- In der Rangliste ist Apple auf **Platz 2 von 5** – die zweite höchste operative Marge unter den Vergleichsfirmen [10].', 'de', 2, 5, 10],
  ['  Das Unternehmen belegt Platz 1 von 6 und befindet sich damit im oberen Viertel der Gruppe [5].', 'de', 1, 6, 5],
  ['  Das Unternehmen belegt Platz 4 von 5 und liegt damit in der mittleren Hälfte der Vergleichsgruppe [7].', 'de', 4, 5, 7],
  ['Der Unternehmenswert zu Umsatz beträgt 44,60 [2] und liegt damit an **Platz 1 von 10**, das oberste Viertel der Vergleichsgruppe [3].', 'de', 1, 10, 3, fact(2, 44.6, 'ratio')],
  ['In comparison it ranks 3 of 5 among its peers, placing it in the middle half of the group [2].', 'en', 3, 5, 2],
  ['Its EV/Revenue equals 13.73 [4] and is ranked 3 of 6, again in the middle half [5].', 'en', 3, 6, 5, fact(4, 13.73, 'ratio')],
  ['The price fell and is ranked 6 of 6, in the bottom quarter of its peers [14].', 'en', 6, 6, 14]
]

test('the id of a place later in the same sentence clears it when both figures fit', () => {
  for (const [text, lang, place, total, id, other] of REAL) {
    const run = (p: number, t: number) => checkNumbers(text, [{ ...fact(id, p, 'count'), total: t }, ...(other ? [other] : [])], lang)
    assert.deepEqual(run(place, total), { text, untagged: 0, mismatched: 0, misquoted: 0 })
    // A place or a total the fact does not have: one mark at the place, none at the id.
    const marked = text.replace(/(?:Platz|ranks|ranked) \d+ (?:von|of) \d+/, '$& [?]')
    for (const [p, t] of [[place + 1, total + 1], [place, total + 1]]) assert.deepEqual(run(p, t), { text: marked, untagged: 1, mismatched: 0, misquoted: 0 })
  }
})

test('a place without an id in its own sentence stays marked', () => {
  const six: Fact[] = [[2, 1, 6], [5, 6, 8], [10, 2, 6]].map(([id, place, total]) => ({ ...fact(id, place, 'count'), total }))
  for (const [text, lang] of [
    ['KO verzeichnet ein moderates Umsatzwachstum (Platz 6/8 [?]).', 'de'],
    ['AMZN ist mit Platz 2 von 6 [?] in der mittleren Hälfte der Vergleichsgruppe.', 'de'],
    ['Bei einigen Größen wie dem Unternehmenswert-zu-Umsatz (Platz 1 von 6 [?]) erreicht AAPL die höchste Position, während es bei anderen in der mittleren Hälfte liegt.', 'de'],
    // The id stands behind the end of the sentence, the line or the table cell, or behind another figure.
    ...['. Die Marge ist hoch', '! Die Marge ist hoch', '? Die Marge ist hoch', '; die Marge ist hoch', ', und zwar:\n- die Marge', '\nDie Marge ist hoch', ' | die Marge', ', nach 5 Tagen also hoch', ', beim KGV.Die Marge ist hoch', '… Die Marge der Gruppe ist hoch'].map((x) => [`Platz 1 von 6 [?]${x} [2].`, 'de'] as const),
    ...['. The margin is high', '; the margin is high', ' by the PE.The margin is high', '… The margin of the group is high', ', namely:\n- the margin', ' | the margin'].map((x) => [`It ranks 1 of 6 [?]${x} [2].`, 'en'] as const)
  ] as const)
    assert.deepEqual(checkNumbers(text.replace(' [?]', ''), six, lang), { text, untagged: 1, mismatched: 0, misquoted: 0 })
  // A colon within the line and the dot of a ticker end no sentence; only the first id counts.
  for (const text of ['Platz 1 von 6: das heißt, der höchste Wert der ganzen Gruppe [2].', 'Platz 1 von 6, womit SAP.DE in der Gruppe ganz vorn liegt [2].', 'Platz 1 von 6 vor BRK.B, BP.L und anderen großen Firmen [2].']) assert.deepEqual(checkNumbers(text, six, 'de'), { text, untagged: 0, mismatched: 0, misquoted: 0 })
  assert.equal(checkNumbers('Platz 1 von 6, also ganz vorn beim Wachstum [10] und beim Wert [2].', six, 'de').untagged, 1)
})

test('a hostile long line with a place is checked at once', () => {
  for (const x of [' ', ' a', ', ', ': ', ' (', '*', ' -', ' **a**', ', im oberen Viertel']) {
    const line = 'Platz 7 von 9' + x.repeat(20000 / x.length)
    const start = performance.now()
    marks(line, 'de')
    assert.ok(performance.now() - start < 100, JSON.stringify(x))
  }
})

test('an id some words after a whole rank clears it only when both figures fit', () => {
  for (const [text, want, lang] of [
    ['Platz 7 von 9 Firmen beim KGV [12].', [0, 0], 'de'],
    ['Platz 7 von 9 Firmen der Branche beim Verhältnis von Kurs zu Gewinn [12].', [0, 0], 'de'],
    ['auf dem 7. Platz von 9 Firmen beim Verhältnis von Kurs zu Gewinn [12].', [0, 0], 'de'],
    ['7 von 9 Firmen beim KGV [12].', [0, 0], 'de'],
    ['Platz 1 von 5 Firmen beim KGV und damit oberes Viertel [2].', [0, 0], 'de'],
    ['rank 7 of 9 compared companies by operating margin [12].', [0, 0], 'en'],
    ['It ranks 7th of 9 companies by growth [12].', [0, 0], 'en'],
    ['Platz 7 von 9 beim **KGV** [12].', [0, 0], 'de'],
    ['Platz 7 von 9 **Firmen** beim **KGV (letztes Jahr)** [12].', [0, 0], 'de'],
    ['Platz 6 von 9 Firmen beim **KGV** [12].', [1, 0], 'de'],
    // Wrong place, wrong total, the id of an ordinary fact.
    ['Platz 6 von 9 Firmen beim KGV [12].', [1, 0], 'de'],
    ['Platz 7 von 10 Firmen beim KGV [12].', [1, 0], 'de'],
    ['Platz 7 von 9 Firmen beim KGV [11].', [1, 0], 'de'],
    ['rank 6 of 9 compared companies by operating margin [12].', [1, 0], 'en'],
    ['It ranks 6th of 9 companies by growth [12].', [1, 0], 'en'],
    ['rank 7 of 10 compared companies by operating margin [12].', [1, 0], 'en'],
    ['rank 7 of 9 compared companies by operating margin [11].', [1, 0], 'en'],
    // Without a rank word or ordinal: the old rules.
    ['6 von 9 Firmen beim KGV [12].', [2, 0], 'de'],
    // There a comma stops the search: the id may belong to another figure. With a rank word or an ordinal it does not.
    ['Der F-Score liegt bei soliden und guten 7 von 9, das KGV im oberen Bereich der Gruppe [12].', [2, 0], 'de'],
    ['The F-Score shows a solid and good 7 of 9, the PE in the upper range of the group [12].', [2, 0], 'en'],
    ['auf dem 7. Platz von 9 Firmen, also im Mittelfeld der Gruppe [12].', [0, 0], 'de'],
    ['It is 7th of 9 companies, in the middle of the whole group [12].', [0, 0], 'en'],
    // A figure, a clause end or another count in between.
    ['Platz 7 von 9 Firmen mit 28,4 [11] beim KGV [12].', [1, 0], 'de'],
    ['Platz 7 von 9 Firmen; beim KGV aber hoch [12].', [1, 0], 'de'],
    ['Platz 7 von 9 Firmen, beim KGV aber hoch [12].', [0, 0], 'de'],
    ['Rank 7 of 9 companies. The margin is high [12].', [1, 0], 'en'],
    ['Platz 7 von 9 Punkten beim KGV [12].', [1, 0], 'de'],
    // The longer distance needs the total.
    ['Platz 7 der Firmen beim KGV [12].', [1, 0], 'de'],
    // Two words or the quarter phrase: still one mark at the id.
    ['Platz 6 von 9 beim KGV [12].', [0, 1], 'de'],
    ['Platz 2 von 5 Firmen im oberen Viertel [2].', [0, 1], 'de'],
    ['Platz 7 [12] von 9 Firmen im Vergleich beim KGV [11].', [0, 0], 'de']
  ] as const)
    assert.deepEqual(marks(text, lang), want, text)
})

test('a long report full of bold words is checked at once', () => {
  const start = performance.now()
  marks('7 von 9 a** **b** **c** **d** **e** **f** **g** **h** **i '.repeat(100), 'de')
  assert.ok(performance.now() - start < 2000) // was about 250 ms per phrase
})

test('every metric label of the peer sheet may stand between a rank and its id', () => {
  for (const { label } of Object.values(METRICS))
    for (const [text, lang] of [
      [`Platz 7 von 9 Firmen bei ${label} [12].`, 'de'],
      [`Platz 7 von 9 bei der ${label} [12].`, 'de'],
      [`rank 7 of 9 companies by ${EN[label]} [12].`, 'en'],
      [`rank 7 of 9 by the ${EN[label]} [12].`, 'en']
    ] as const) {
      assert.deepEqual(marks(text, lang), [0, 0], text)
      assert.deepEqual(marks(text.replace('7', '6'), lang), [1, 0], text)
      assert.deepEqual(marks(text.replace('12', '11'), lang), [1, 0], text)
    }
})

test('what only looks like a rank is checked as before', () => {
  for (const [text, lang, want] of [
    ['F-Score 7 von 9 Punkten [4].', 'de', [0, 0]],
    ['The F-Score is 7 out of 9 [4].', 'en', [0, 0]],
    // The right figures with the rank's id are still no F-Score.
    ['Der F-Score liegt bei 7 von 9 [12].', 'de', [1, 1]],
    ['in 7 von 9 Jahren [12].', 'de', [1, 0]],
    ['in 7 of the last 9 quarters [12].', 'en', [2, 0]],
    ['7 von 9 Quartalen [12].', 'de', [2, 0]],
    ['in 7 von 9 letzten Jahren [12].', 'de', [2, 0]],
    ['in 7 von 9 **Jahren** [12].', 'de', [2, 0]],
    ['7 von 9 möglichen Punkten [12].', 'de', [0, 0]],
    ['in 3 von 5 Jahren.', 'de', [1, 0]],
    ['an 5 von 20 Handelstagen.', 'de', [0, 0]],
    ['von 3,1 % auf 7,9 % [13].', 'de', [1, 0]],
    ['von 3,1 % auf 7,9 % [12].', 'de', [1, 1]],
    ['3 bis 5 von 9 [12].', 'de', [1, 1]],
    ['3 bis 7 von 9 [12].', 'de', [2, 1]],
    ['Platz 3-7 von 9 [12].', 'de', [2, 1]],
    ['28,7 von 9 [12].', 'de', [1, 1]],
    ['7 von 9,5 % [12].', 'de', [1, 1]],
    ['KGV 28,4 [12].', 'de', [0, 1]],
    ['KGV 28,4 [11] und 12 Firmen [12].', 'de', [1, 0]],
    ['1. Platz zwei beim KGV', 'de', [0, 0]],
    ['Stand 14. Dezember [12].', 'de', [0, 0]],
    ['1. Umsatzwachstum [12]', 'de', [0, 0]],
    ['As of December 14th [12].', 'en', [0, 0]],
    ['Das Treffen fand am 1. statt. Von 5 Firmen fehlt der Wert.', 'de', [0, 0]],
    ['The split took place 5 times.', 'en', [0, 0]],
    ['The firm placed 8 [15] orders.', 'en', [0, 0]],
    ['on the 1st of 12 months', 'en', [0, 0]],
    ['the 1st of 5 steps', 'en', [0, 0]],
    ['der 1. von 5 Schritten', 'de', [0, 0]],
    ['am 1. von 5 Handelstagen', 'de', [0, 0]],
    ['The meeting takes place 5 January.', 'en', [0, 0]],
    ['With a stop in place 5 % below.', 'en', [0, 0]],
    ['The rule has been in place 20 days.', 'en', [0, 0]]
  ] as const)
    assert.deepEqual(marks(text, lang), want, text)
  // A quoted headline of the notes stays unchecked.
  const q = checkNumbers('„Firma steigt auf Platz 1 von 5“', RANKS.de, 'de', [], ['Schlagzeile: „Firma steigt auf Platz 1 von 5“'])
  assert.equal(q.untagged, 0)
})

test("the figure in a compared firm's name is no figure, the same figure elsewhere is", () => {
  assert.equal(EN['Vergleichsfirmen: {names}'], 'Compared companies: {names}')
  const names = 'VALERO ENERGY CORP, PHILLIPS 66, Motel 6 Corp'
  for (const [lang, note] of [['de', 'Vergleichsfirmen: '], ['en', 'Compared companies: ']] as const) {
    const run = (text: string, notes = [note + names]) => {
      const r = checkNumbers(text, RANKS[lang], lang, [], notes)
      return [r.untagged, r.mismatched]
    }
    for (const text of ['Phillips 66 und Motel 6 Corp.', '**PHILLIPS 66**, Phillips 66 [11].', 'MOTEL 6 CORP', 'Phillips 66 wächst']) assert.deepEqual(run(text), [0, 0], text)
    for (const text of ['66 %', 'stieg auf 66', 'Phillips 66 %', 'Phillips 66 USD', 'Phillips 66  USD', 'Phillips 66 billion', 'Phillips 66 Mio. Euro', 'Phillips 66 Mrd. USD', 'Phillips 66 points', 'Phillips 66 Punkte', lang === 'de' ? 'Phillips 66,5' : 'Phillips 66.5', 'Phillips 67', 'McPhillips 66', 'Valero 66', 'Phillips: 66']) assert.deepEqual(run(text), [1, 0], text)
    // No other note lends its names.
    assert.deepEqual(run('Phillips 66', ['Klumpen: ' + names, `Schlagzeile: „${note}${names}“`]), [1, 0])
  }
})

test("the figure in the analysed firm's own name is no figure either", () => {
  assert.equal(EN['Name laut SEC: {name}'], 'Name according to the SEC: {name}')
  assert.equal(EN['Name am Stichtag: {name}'], 'Name on the cut-off date: {name}')
  for (const [lang, start, free, marked] of [
    ['de', ['Name laut SEC: ', 'Name am Stichtag: '], ['Phillips 66 liegt auf Platz 7 von 9 [12].', '**PHILLIPS 66** wächst'], ['66 %', 'stieg auf 66', 'Phillips 66 %', 'Phillips 66 USD', 'Phillips 66 Mrd. USD', 'Phillips 67']],
    ['en', ['Name according to the SEC: ', 'Name on the cut-off date: '], ['Phillips 66 ranks 7 of 9 [12].', '**PHILLIPS 66** grows'], ['66 %', 'rose to 66', 'Phillips 66 %', 'Phillips 66 USD', 'Phillips 66 billion', 'Phillips 67']]
  ] as const) for (const note of start.map((x) => x + 'PHILLIPS 66')) {
    const run = (text: string, n: string) => {
      const r = checkNumbers(text, RANKS[lang], lang, [], [n])
      return [r.untagged, r.mismatched]
    }
    for (const text of free) assert.deepEqual(run(text, note), [0, 0], text)
    for (const text of marked) assert.deepEqual(run(text, note), [1, 0], text)
    // Only the note itself, at its start.
    for (const other of [`Schlagzeile: „${note}“`, (lang === 'de' ? 'Früherer Name: ' : 'Former name: ') + 'PHILLIPS 66']) assert.deepEqual(run('Phillips 66', other), [1, 0], other)
  }
})

test('both days of a date range are a date, a figure beside a date is not', () => {
  for (const [lang, free, marked] of [
    ['de', ['Rückgang (2. bis 25. Juni)', 'vom 2. bis 25. Juni 2026', 'am 2. und 25. Juni', '2.–25. Juni', '2. – 25. Juni'], ['stieg auf 5 bis 25. Juni', 'stieg auf 5. Bis 25. Juni fiel sie', 'stieg auf 12 – 3. Juni war das Hoch', 'stieg auf 3,12-25. Juni', 'stieg um 2 % bis 25. Juni', 'stieg auf 72.\n- 25. Juni: neues Hoch']],
    ['en', ['fell (June 2–25)', 'from June 2-25, 2026', 'from 2-25 June 2026'], ['rose from June 2 to 25 %', 'rose to 12 – 3 June was the high', 'June 2-25 %', 'In June 20-25 analysts raised targets', 'In March 40-45 USD was support', 'rose to 72.\n- 25 June: new high']]
  ] as const) {
    for (const text of free) assert.equal(checkNumbers(text, facts, lang).untagged, 0, text)
    for (const text of marked) assert.equal(checkNumbers(text, facts, lang).untagged, 1, text)
  }
})

test('averages in a list share the name: "SMA 20, 50 und 200 [3] [5] [7]" holds no wrong value', () => {
  const sheet = [20, 50, 200].map((n, i) => ({ ...fact(3 + 2 * i, -4.2 - i), label: 'Abstand Kurs zu SMA ' + n }))
  const run = (text: string, lang: 'de' | 'en' = 'de') => checkNumbers(text, sheet, lang, ALLOWED.rating).mismatched
  for (const text of ['Der Kurs liegt unter SMA 20, 50 und 200 [3] [5] [7].', 'unter SMA 20 [3], 50 [5] und 200 [7]', 'unter SMA 20/50/200 [3][5][7]', 'unter SMA 50 und 200 [5, 7]']) assert.equal(run(text), 0, text)
  assert.equal(run('below the SMA 20, 50, and 200 [3] [5] [7]', 'en'), 0)
  // The id must cite that average, exist, and the figure must belong to the list.
  for (const text of ['unter SMA 20, 50 und 200 [3]', 'unter SMA 20, 50 und 200 [7, 99]', 'unter SMA 20, der Kurs bei 200 [7]', 'unter SMA 20 und 200 % [7]', 'RSI 14 und 200 [7]']) assert.equal(run(text), 1, text)
})

test('Form 4 and 10b5-1 are names', () => {
  const sheet = [fact(1, 169.6, 'ratio'), fact(2, 8, 'count'), fact(3, 2, 'count')]
  const marks = (text: string, lang: 'de' | 'en') => {
    const r = checkNumbers(text, sheet, lang)
    return r.untagged + r.mismatched
  }
  const names: [string, 'de' | 'en'][] = [
    ['Zwei Personen verkauften laut Form 4 [3].', 'de'], ['Two people sold according to Form 4 [3].', 'en'],
    ['Das steht in Form 4. Danach kam nichts.', 'de'], ['This is in Form 4. Nothing followed.', 'en'],
    ['Laut Form 4, Form 4/A und Formular 4 gab es Verkäufe.', 'de'], ['Per Form 4, Form 4/A and the Form 4 filings there were sales.', 'en'],
    ['Die Form 4-Meldung und die Form-4-Meldung.', 'de'], ['The **Form\u00A04** filing.', 'en'],
    ['Verkauft wurde nach einem 10b5-1-Plan.', 'de'], ['Sold under a 10b5-1 plan, Rule 10b5-1(c).', 'en'],
    ['Verkauft wurde nach 10b5\u20111.', 'de'], ['Sold under a 10b5\u20111 plan.', 'en'],
    // A real figure right after the name is checked as ever: here with its id.
    ['Laut Form 4 169,6 Mio. USD [1] und laut Form 4 8 [2] Personen.', 'de'], ['Per Form 4 169.6 million USD [1], per Form 4 8 [2] people, per 10b5-1 2 [3].', 'en'],
    // A currency before that figure belongs to it, not to the 4.
    ['Per Form 4 $169.6 million [1], per Form 4 USD 169.6 million [1].', 'en'], ['Laut Form 4 EUR 169,6 [1] Mio.', 'de'], ['The Form 4 European filers.', 'en']
  ]
  for (const [text, lang] of names) assert.equal(marks(text, lang), 0, text)
  const figures: [string, 'de' | 'en'][] = [
    ['Es stieg in Form 4 % an.', 'de'], ['It rose in Form 4 % more.', 'en'],
    ['Es stieg in Form 4,2 % an.', 'de'], ['It rose in Form 4.2 % more.', 'en'],
    ['Es fiel in Form 4 Prozent.', 'de'], ['It fell in Form 4 percent.', 'en'],
    ['Es waren in Form 4 Mio. USD.', 'de'], ['It was in Form 4 million USD.', 'en'], ['It was in Form 4 USD.', 'en'],
    // Every unit the check knows, also written out, in a range and after bold.
    ...['Tsd. Stück', 'Tausend Stück', 'Mrd. USD', 'Punkte', 'Basispunkte', 'CHF', 'JPY', 'x', '€'].map((u): [string, 'de'] => [`Es waren in Form 4 ${u} mehr.`, 'de']),
    ...['thousand shares', 'bn USD', 'trillion', 'points', 'basis points', 'pct', 'CHF', 'JPY', 'x', '$'].map((u): [string, 'en'] => [`It was in Form 4 ${u} more.`, 'en']),
    ['Es stieg in **Form 4** % an.', 'de'], ['It rose in **Form 4** % more.', 'en'],
    // Only a currency can belong to the next figure, a percent sign or "x" never.
    ['Es stieg in Form 4 % 8 Tage lang.', 'de'], ['Es stieg in Form 4 Prozent 2025.', 'de'], ['It rose in Form 4 percent 8 days later.', 'en'], ['It rose in Form 4 x 2026.', 'en'],
    ['Laut Form 4 7 Personen.', 'de'], ['Per Form 4. 7 people sold.', 'en'], ['Laut Form 4 9 [2] Personen.', 'de'],
    ['Der Plan 10b5-1 betraf 7 Personen.', 'de'], ['Plan 10b5-1 covered 7 people.', 'en'], ['Form 42 gibt es nicht.', 'de'], ['The platform 4 rose.', 'en']
  ]
  for (const [text, lang] of figures) assert.equal(marks(text, lang), 1, text)
  // Both ends of a range.
  for (const [text, lang] of [['Es stieg in Form 4 - 5 % an.', 'de'], ['It rose in Form 4 – 5 % more.', 'en']] as const) assert.equal(marks(text, lang), 2, text)
  // "10b5-1" ends at a comma or dot, not before a decimal.
  for (const [text, lang, n] of [['Nach 10b5-1, dann Schluss. Nach 10b5-1.', 'de', 0], ['Under 10b5-1, then none. Under 10b5-1.', 'en', 0], ['Es waren 10b5-1,5 Mio. Stück.', 'de', 1], ['It was 10b5-1.5 million.', 'en', 1]] as const)
    assert.equal(marks(text, lang), n, text)
})

test('Mio. before a currency ends no clause', () => {
  const sheet = [fact(1, 169.6, 'ratio')]
  const marks = (text: string, lang: 'de' | 'en') => checkNumbers(text, sheet, lang).untagged
  for (const space of [' ', '\u00A0', '\u202F']) {
    assert.equal(marks(`Verkauft wurden 169,6${space}Mio.${space}USD [1].`, 'de'), 0)
    const wrong = checkNumbers(`Verkauft wurden 170,6${space}Mio.${space}USD [1].`, sheet, 'de')
    assert.deepEqual([wrong.untagged, wrong.text], [1, `Verkauft wurden 170,6 [?]${space}Mio.${space}USD [1].`])
  }
  assert.equal(marks('Sold were 169.6 million USD [1].', 'en'), 0)
  assert.equal(marks('Sold were 170.6 million USD [1].', 'en'), 1)
  assert.equal(marks('Es waren 169,6 Mio. Danach [1] kam nichts.', 'de'), 1)
})

test('a late id counts for a whole figure only when it cites a count of exactly that value', () => {
  const count = (id: number, value: number): Fact => ({ ...fact(id, value, 'count') })
  const sheet = [count(14, 8), count(15, 6), fact(7, 3.1), fact(8, 3, 'ratio'), { ...count(12, 3), total: 9 }]
  const n = (s: string, lang: 'de' | 'en') => checkNumbers(s, sheet, lang).untagged
  assert.equal(n('Es verkauften 8 Personen [14].', 'de'), 0)
  assert.equal(n('8 people sold [14].', 'en'), 0)
  assert.equal(n('Davon 6 nach festem Plan [15].', 'de'), 0)
  assert.equal(n('Of these 6 under a plan [15].', 'en'), 0)
  assert.equal(n('7 Personen [14].', 'de'), 1)
  assert.equal(n('7 people [14].', 'en'), 1)
  assert.equal(n('Rund 3 Analysten sehen das so [7].', 'de'), 1)
  assert.equal(n('Around 3 analysts see it so [8].', 'en'), 1)
  assert.equal(n('3 Firmen liegen vorn [12].', 'de'), 1)
  assert.equal(n('8 Personen [99].', 'de'), 1)
  assert.equal(n('8 Personen, die verkauften [14].', 'de'), 1)
  assert.equal(n('8 people who sold, said [14].', 'en'), 1)
  assert.equal(n('Minus 8 Personen [14].', 'de'), 0)
  // A unit or a currency makes it another figure than a count of 8.
  const figures: [string, 'de' | 'en'][] = [
    ...['Verkauft wurden 8 Mio. USD [14].', 'Verkauft wurden 8 Mrd. USD [14].', 'Es waren 8 Tausend Stück [14].', 'Der Kurs fiel um 8 Prozentpunkte [14].', 'Das sind €8 je Aktie [14].', 'Das sind **8** € je Aktie [14].',
      'Es waren 8 Billionen USD [14].', 'Es waren 8 volle Prozent [14].', 'Das sind 8 Cent je Aktie [14].', 'Das sind EUR 8 je Aktie [14].', 'Der Kurs stieg 8 mal [14].'].map((s): [string, 'de'] => [s, 'de']),
    ...['Insiders sold 8 million USD [14].', 'It fell 8 basis points [14].', 'It fell 8 basis-points [14].', 'That is $8 per share [14].', 'That is **$8** per share [14].', 'They sold USD 8 million [14].', 'They sold **8** USD million [14].',
      'That is 8 cents per share [14].', 'That is 8 dollars per share [14].', 'It costs 8 times earnings [14].', 'They sold for CHF 8 each [14].', 'That is USD about 8 per share [14].', 'That is USD: 8 per share [14].'].map((s): [string, 'en'] => [s, 'en'])
  ]
  for (const [text, lang] of figures) assert.equal(n(text, lang), 1, text)
  // Both ends of a range; a sum with its own id before the people is none of theirs.
  assert.equal(n('That is $5\u20138 per share [14].', 'en'), 2)
  assert.equal(n('Das sind USD 5 bis 8 je Aktie [14].', 'de'), 2)
  for (const [text, lang] of [['3,1 % USD [7] von 8 Personen [14]', 'de'], ['8 Personen [14]', 'de'], ['8 people [14]', 'en'], ['**8** Personen verkauften [14].', 'de'], ['Laut SEC 8 Personen [14].', 'de'], ['Per SEC 8 people sold [14].', 'en'], ['8 insiders of IBM [14].', 'en']] as const)
    assert.equal(n(text, lang), 0, text)
  assert.equal(n('Es waren −8 Personen [14].', 'de'), 1)
})

test('the quarterly review: the end date, a quarter number and the form are no figures to mark', () => {
  assert.deepEqual(ALLOWED.quarter, [])
  const q = [fact(3, 7.94)]
  for (const [text, lang] of [['Umsatz stieg im Quartal bis 2025-09-27 um 7,94 % [3] (Q4, 10-K)', 'de'], ['Revenue rose in the quarter to 2025-09-27 by 7.94% [3] (Q4, 10-K)', 'en']] as const) {
    const r = checkNumbers(text, q, lang, ALLOWED.quarter)
    assert.deepEqual([r.untagged, r.mismatched, r.text], [0, 0, text], lang)
  }
})

test('the risks: a risk number (R3) and the form are no figures to mark, the counts need their ids', () => {
  assert.deepEqual(ALLOWED.filing, [])
  const q = [fact(1, 23, 'count'), fact(2, 4, 'count')]
  for (const [text, lang] of [['Von 23 [1] Risiken sind 4 [2] neu, darunter R3 und R12 (10-K).', 'de'], ['Of 23 [1] risks, 4 [2] are new, among them R3 and R12 (10-K).', 'en']] as const) {
    const r = checkNumbers(text, q, lang, ALLOWED.filing)
    assert.deepEqual([r.untagged, r.mismatched, r.text], [0, 0, text], lang)
  }
  assert.equal(checkNumbers('Es sind 4 neue Risiken.', q, 'de', ALLOWED.filing).untagged, 1)
  assert.equal(checkNumbers('There are 4 new risks.', q, 'en', ALLOWED.filing).untagged, 1)
})

// Stage 2-4c: a quote from the sheet's foreign text (description, report excerpts) must stand there word for word.
const READING = ['Net sales increased 8% due to higher iPhone® sales; Services grew on higher demand for advertising. Apple’s gross margin was 46.2% – up from 45.9%.']
const quoteCheck = (text: string, lang: 'de' | 'en', texts: readonly string[] = READING, notes: string[] = []) => {
  const r = checkNumbers(text, facts, lang, [], notes, texts)
  return [r.untagged, r.mismatched, r.misquoted, r.text] as const
}

test('a word-for-word quote is skipped and its figures count', () => {
  for (const [text, lang] of [['Laut Bericht: „net sales increased 8% due to higher iPhone sales“.', 'de'], ['The report says "net sales increased 8% due to higher iPhone sales".', 'en']] as const) {
    assert.deepEqual(quoteCheck(text, lang), [0, 0, 0, text], lang)
    // Without foreign text the figure is checked as before.
    assert.deepEqual(quoteCheck(text, lang, []), [1, 0, 0, text.replace('8%', '8% [?]')], lang)
  }
})

test('a changed quote is marked right after its closing mark, its figures checked', () => {
  assert.deepEqual(quoteCheck('Laut Bericht: „net sales increased 9% due to higher iPhone sales“.', 'de'), [1, 0, 1, 'Laut Bericht: „net sales increased 9% [?] due to higher iPhone sales“ [z≠].'])
  assert.deepEqual(quoteCheck('The report says "net sales rose 8% due to higher iPhone sales".', 'en'), [1, 0, 1, 'The report says "net sales rose 8% [?] due to higher iPhone sales" [z≠].'])
  // A figure cut short is no word-for-word quote ("increased 1" in "increased 12%", "was 46" in "was 46.2%").
  assert.deepEqual(quoteCheck('„gross margin was 46“', 'de', READING).slice(2), [1, '„gross margin was 46 [?]“ [z≠]'])
  assert.deepEqual(quoteCheck('"net sales increased 8"', 'en', ['Net sales increased 85% in the year.']).slice(2), [1, '"net sales increased 8 [?]" [z≠]'])
})

test('typographic variants pass: quotation marks, apostrophes, dashes, ® and spaces', () => {
  for (const [text, lang] of [['Apple meldet: „Apple\'s gross margin was 46.2% - up from 45.9%“.', 'de'], ['Apple wrote “higher  iPhone sales; Services grew” and "Apple’s gross margin was 46.2%".', 'en']] as const)
    assert.deepEqual(quoteCheck(text, lang), [0, 0, 0, text], lang)
})

test('ellipsis parts are checked one by one', () => {
  for (const [text, lang] of [['„net sales increased 8% … higher demand for advertising“', 'de'], ['"... due to ... higher demand"', 'en'], ['"net sales increased 8% [...] Services grew"', 'en']] as const)
    assert.deepEqual(quoteCheck(text, lang), [0, 0, 0, text], text)
  // One part not in the source marks the whole quote.
  assert.deepEqual(quoteCheck('„net sales increased 8% … higher demand for hardware“', 'de').slice(1), [0, 1, '„net sales increased 8% [?] … higher demand for hardware“ [z≠]'])
  assert.deepEqual(quoteCheck('"net sales increased 8% ... higher demand for hardware"', 'en').slice(1), [0, 1, '"net sales increased 8% [?] ... higher demand for hardware" [z≠]'])
  // A figure on its own between the dots is not proven by the words around it.
  assert.deepEqual(quoteCheck('"net sales increased … 12% … due to higher iPhone sales"', 'en').slice(0, 3), [1, 0, 1])
})

test('a German translation in quotes is marked', () => {
  assert.deepEqual(quoteCheck('Apple schreibt: „Der Umsatz stieg um 8 % wegen höherer iPhone-Verkäufe“.', 'de'), [1, 0, 1, 'Apple schreibt: „Der Umsatz stieg um 8 % [?] wegen höherer iPhone-Verkäufe“ [z≠].'])
  assert.deepEqual(quoteCheck('Apple writes "Umsatz stieg wegen iPhone".', 'en'), [0, 0, 1, 'Apple writes "Umsatz stieg wegen iPhone" [z≠].'])
})

test('short quotes and sheets without foreign text stay as before', () => {
  // Short: under 3 words and 12 characters.
  for (const [text, lang] of [['Das Wort „Rekord“ und „8 %“ fielen.', 'de'], ['The word "record" and "8 %" came up.', 'en']] as const)
    assert.deepEqual(quoteCheck(text, lang), [1, 0, 0, text.replace('8 %', '8 % [?]')], lang)
  // A quoted headline of the notes stays skipped, with or without foreign text.
  const notes = ['Schlagzeile vom 2026-12-09 (AP): „Umsatz steigt um 12 % im Quartal“', 'Headline (AP): „Q4 sales up 8 % on iPhone“']
  for (const texts of [[], READING]) {
    assert.deepEqual(quoteCheck('AP: „Umsatz steigt um 12 % im Quartal“.', 'de', texts, notes).slice(0, 3), [0, 0, 0])
    assert.deepEqual(quoteCheck('AP: "Q4 sales up 8 % on iPhone".', 'en', texts, notes).slice(0, 3), [0, 0, 0])
  }
  assert.equal(checkNumbers('Kurs 12,34 % [3].', facts, 'de').misquoted, 0)
})

test('an id inside a quote does not make it a misquote, and stays in the text', () => {
  for (const [text, lang] of [['Laut Bericht: „Apple’s gross margin was 46.2% [3]“.', 'de'], ['The report says "net sales increased 8% [5] due to higher iPhone sales".', 'en']] as const)
    assert.deepEqual(quoteCheck(text, lang), [0, 0, 0, text], lang)
  // Only ids are left out: a bracket with a figure of the model's own is no part of the source.
  assert.deepEqual(quoteCheck('"net sales increased [12% more] due to higher iPhone sales"', 'en').slice(0, 3), [1, 0, 1])
})

test('a quote of one word is no quote to check; a figure in it is checked as usual', () => {
  for (const [text, lang] of [['Das ist eine „Kaufgelegenheit“ für Anleger.', 'de'], ['A real "turnaround-story" for investors.', 'en']] as const)
    assert.deepEqual(quoteCheck(text, lang), [0, 0, 0, text], lang)
  assert.deepEqual(quoteCheck('Ein „Rekordquartal/12%“.', 'de'), [1, 0, 0, 'Ein „Rekordquartal/12% [?]“.'])
})

// Stage 2-4d, found in Qwen runs: JPM quotes across a list bullet, SAP turns inner double quotes into single ones.
test('a list bullet and nested quotation marks in the source do not make a misquote', () => {
  const src = ['Consequences include: •loss of clients •restrictions on offering certain products or services, and •loss of permission to operate certain businesses. Firms face “zero-day” attacks every week.']
  for (const [text, lang] of [
    ['The text names "restrictions on offering certain products or services, and loss of permission to operate certain businesses".', 'en'],
    ['Der Bericht nennt „restrictions on offering certain products or services, and loss of permission“.', 'de'],
    ['The report warns that "firms face \'zero-day\' attacks every week".', 'en'],
    ['Der Bericht warnt: „Firms face ‚zero-day‘ attacks every week“.', 'de']
  ] as const)
    assert.deepEqual(quoteCheck(text, lang, src), [0, 0, 0, text], text)
  // A changed word is still a misquote.
  assert.equal(quoteCheck('The report warns that "firms face \'one-day\' attacks every week".', 'en', src)[2], 1)
  assert.equal(quoteCheck('Der Bericht nennt „restrictions on offering certain products, and loss of permission“.', 'de', src)[2], 1)
})

// Stage 2-4d, found in Qwen runs: "7 are new relative to the prior-year filing [2]" got a false [?].
test('a whole count may cite its id further on in the clause, also past a date', () => {
  const count = (id: number, value: number): Fact => fact(id, value, 'count')
  const sheet = [count(2, 7), count(3, 5), { ...count(4, 6), total: 9 }, fact(5, 7)]
  const n = (s: string, lang: 'de' | 'en') => checkNumbers(s, sheet, lang).untagged
  for (const [text, lang] of [
    ['Of these, 7 are new relative to the prior-year filing [2].', 'en'],
    ['5 headings from the 2025-02-14 filing were dropped [3].', 'en'],
    ['Davon sind 7 gegenüber dem Bericht des Vorjahres neu hinzugekommen [2].', 'de'],
    ['5 Überschriften aus dem Bericht vom 2025-02-14 wurden gestrichen [3].', 'de'],
    // 8 words between figure and id is the limit; 9 is too far (below).
    ['Of these, 7 are new when set against the older filing [2].', 'en']
  ] as const)
    assert.equal(n(text, lang), 0, text)
  assert.equal(n('Of these, 7 are new when set against the much older filing [2].', 'en'), 1)
  for (const [text, lang] of [
    // Too far, another value, a rank with a total, a percent, a clause end or a unit in between.
    ['Of these, 7 are new when set against the much older filing of last year [2].', 'en'],
    ['Davon sind 6 gegenüber dem Bericht des Vorjahres neu hinzugekommen [2].', 'de'],
    ['Of these, 6 sit in the upper part of the whole group [4].', 'en'],
    ['Davon sind 7 gegenüber dem Bericht des Vorjahres neu hinzugekommen [5].', 'de'],
    ['Of these, 7 are new; the prior-year filing had fewer [2].', 'en'],
    ['Es waren 7 Millionen gegenüber dem Bericht des Vorjahres [2].', 'de']
  ] as const)
    assert.equal(n(text, lang), 1, text)
})

test('rating: an allowed figure counts only without a unit, except the VaR levels', () => {
  const sheet = [...facts, fact(25, 2.14)]
  const run = (text: string, lang: 'de' | 'en', bareOnly = true) =>
    checkNumbers(text, sheet, lang, ALLOWED.rating, [], [], bareOnly, ALLOWED_WITH_UNIT.rating).untagged
  const cases: [string, 'de' | 'en', number][] = [
    ['Die Rendite über 5 % würde das Bild ändern.', 'de', 1],
    ['A yield above 5% would change the view.', 'en', 1],
    ['Ein Kurs unter 200 USD', 'de', 1],
    ['a price below 200 USD', 'en', 1],
    ['Der RSI 30 und der 200-Tage-Schnitt', 'de', 0],
    ['RSI 30 and the 200-day average', 'en', 0],
    ['Value at Risk (95 %) liegt bei 2,14 % [25]', 'de', 0],
    ['value at risk (95%) is 2.14% [25]', 'en', 0],
    // A unit before the figure, a written unit after it, or a multiple: still a threshold of its own.
    ['a close below $200 would change the view', 'en', 1],
    ['ein Schluss unter USD 200', 'de', 1],
    ['buybacks of $5 billion', 'en', 1],
    ['Rückkäufe von 5 Mrd. USD', 'de', 1],
    ['ein Anstieg um 5 Prozentpunkte', 'de', 1],
    ['ein KGV über 30 wäre hoch', 'de', 1],
    ['a P/E above 30 would be high', 'en', 1],
    ['at 30x earnings', 'en', 1],
    ['the 20-day and 50-day averages and RSI 70', 'en', 0],
    ['der RSI über 70 und der 50-Tage-Schnitt', 'de', 0]
  ]
  for (const [text, lang, want] of cases) assert.deepEqual([text, run(text, lang)], [text, want])
  // Other methods (no bareOnly) keep "5 %" free.
  assert.equal(run('Die Rendite über 5 % würde das Bild ändern.', 'de', false), 0)
})

test('quotes: all parts from one source; a quote of the sheet\'s own wording is no misquote, but its figures are checked (DE and EN)', () => {
  const texts = ['The Company faces litigation in several of its markets.', 'Supply depends on partners in Asia and Europe.']
  const own = ['Volatilität braucht mindestens 252 Tagesrenditen; vorhanden sind 120', 'Prognosefehler in Rückblick-Tests, größer als bei „Kurs bleibt gleich“ um']
  for (const [lang, joined, single, mine] of [
    ['de', 'Der Bericht nennt „The Company faces litigation ... depends on partners in Asia“.', 'Der Bericht nennt „The Company faces litigation ... several of its markets“.', 'Laut Blatt sind „vorhanden sind 120“ Renditen da.'],
    ['en', 'The report says "The Company faces litigation ... depends on partners in Asia".', 'The report says "The Company faces litigation ... several of its markets".', 'The sheet says "vorhanden sind 120" returns are there.']
  ] as const) {
    assert.equal(checkNumbers(joined, [], lang, [], [], texts, false, [], own).misquoted, 1, joined)
    assert.equal(checkNumbers(single, [], lang, [], [], texts, false, [], own).misquoted, 0, single)
    const m = checkNumbers(mine, [], lang, [], [], texts, false, [], own)
    assert.deepEqual([m.misquoted, m.untagged], [0, 1], m.text)
  }
})

test('no answer of full length hangs the check', () => {
  const N = 400_000
  const facts = [{ id: 1, label: 'Rendite', value: -5, unit: 'pct', text: '-5 %', source: 's', date: 'd', needsDirection: true }, { id: 2, label: 'Platz', value: 2, total: 9, unit: 'count', text: '2', source: 's', date: 'd' }] as unknown as Fact[]
  const fill = (s: string, n: number) => s.repeat(Math.ceil(n / s.length)).slice(0, n)
  const texts = {
    quotes: '„', quotes2: '„abc def ghi“ ', straight: '"a b c ', ids: '1 [1] ', bare: '1 ', dash: '-5 % ', decimals: '5,1 % [1] ', falling: '5 % [1] ', names: 'a&', ranks: '7 von 9 ', ranks2: 'Platz 7 ', period: '5,1 % über ', periods: '20, ', gave: 'gab 5 % [1] ', broke: 'brach 5 % [1] ', brackets: '[1', digits: '1', dots: '1.', marks: '*', hash: '# ', table: '| 1 |', words: 'abc ', dates: '3 2026-01-01 '
  }
  const time = (s: string, n: number) => {
    const text = fill(s, n)
    const at = performance.now()
    checkNumbers(text, facts, 'de', [5, 20], ['Name laut SEC: Phillips 66', text], ['ein Text'], true, [], [text])
    return Math.round(performance.now() - at)
  }
  // A slow machine (GitHub's) may take over 5 s: a hang is only a time that grows much faster than the text (4 times as long: linear 4, quadratic 16).
  const slow = Object.entries(texts).flatMap(([name, s]) => {
    const ms = time(s, N)
    if (ms < 5000) return []
    const quarter = time(s, N / 4)
    return ms < 8 * quarter ? [] : [`${name}: ${ms} ms, a quarter of it ${quarter} ms`]
  })
  assert.deepEqual(slow, [])
})
