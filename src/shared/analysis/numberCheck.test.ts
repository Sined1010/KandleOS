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
  assert.equal(checkNumbers('Er liegt 2,77 % und damit klar und deutlich darunter [3].', late, 'de').untagged, 1)
  assert.equal(checkNumbers('Er liegt 2,77 % darunter [99].', late, 'de').untagged, 1)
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
