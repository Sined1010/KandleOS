import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang, setLang } from '../i18n.ts'
import type { NewAnalysis } from '../../main/analysisRun.ts'
import { BOOK_VERSION, bookSummary, type BookData, type BookEntry, type BookSettlement } from './book.ts'
import type { RatingResult } from './rating.ts'
import { counterLine, dataNote, directionOf, directionSummary, headlineOf, holdShown, inDirections, inRatings, phoneShare, placeOf, plainSentence, replayAsk, runsInView, shownFor, takenOver, tally, tallyLine } from './simple.ts'

const both = (fn: (lang: 'de' | 'en') => void): void => {
  const before = getLang()
  try {
    for (const l of ['de', 'en'] as const) {
      setLang(l)
      fn(l)
    }
  } finally {
    setLang(before)
  }
}

const rr = (final: RatingResult['final'], draft: RatingResult['draft']): RatingResult => ({ final, draft, horizon: null, reason: null, risk: null })

test('directionOf maps the five ratings to three directions, null for anything else', () => {
  assert.deepEqual(
    (['Buy', 'Overweight', 'Hold', 'Underweight', 'Sell'] as const).map(directionOf),
    ['up', 'up', 'flat', 'down', 'down']
  )
  for (const x of ['Foo', '', 'toString']) assert.equal(directionOf(x as RatingResult['final']), null)
})

test('headlineOf: verbatim sentence, null without rating or version 2', () => {
  const a = (final: RatingResult['final'], v?: typeof BOOK_VERSION): Pick<NewAnalysis, 'rating' | 'ratingVersion'> => ({ rating: rr(final, null), ratingVersion: v })
  const de = ['Die Daten deuten eher auf steigende Kurse hin.', 'Keine klare Richtung: Für steigende und für fallende Kurse spricht derzeit etwa gleich viel.', 'Die Daten deuten eher auf fallende Kurse hin.']
  const en = ['The data points rather to rising prices.', 'No clear direction: about as much currently points to rising as to falling prices.', 'The data points rather to falling prices.']
  both((l) => {
    assert.deepEqual([a('Buy', BOOK_VERSION), a('Hold', BOOK_VERSION), a('Sell', BOOK_VERSION)].map(headlineOf), l === 'de' ? de : en)
  })
  assert.equal(headlineOf(a('Buy')), null)
  assert.equal(headlineOf({ ratingVersion: BOOK_VERSION }), null)
  assert.equal(headlineOf(a('Foo' as RatingResult['final'], BOOK_VERSION)), null)
})

test('plainSentence refuses empty text and any digit', () => {
  assert.equal(plainSentence('RSI 72 [9] ist hoch'), null)
  assert.equal(plainSentence('up 4.2 %'), null)
  assert.equal(plainSentence('  '), null)
  assert.equal(plainSentence(null), null)
  assert.equal(plainSentence(undefined), null)
  assert.equal(plainSentence(' Der Trend ist intakt. '), 'Der Trend ist intakt.')
})

test('plainSentence drops action and rating words, keeps ordinary sentences', () => {
  for (const s of ['Jetzt kaufen.', 'Verkaufen wäre klug.', 'Übergewichten lohnt sich.', 'Untergewicht im Depot.', 'Du solltest warten.', 'Wir empfehlen Vorsicht.', 'Go long now.', 'A SHORT squeeze looms.', 'Buy the dip.', 'Sell into strength.', 'Stay overweight.', 'Underweight tech.', 'We recommend caution.', 'You should wait.'])
    assert.equal(plainSentence(s), null, s)
  for (const s of ['Trend und Risiko halten sich die Waage.', 'Der Kurs steigt seit Wochen.', 'Prices hold up well.', 'The trend is intact.', 'Es gibt wenig Nachrichten.'])
    assert.equal(plainSentence(s), s, s)
})

test('plainSentence also drops umlaut, plural and polite forms, keeps harmless compounds', () => {
  for (const s of ['Käufe überwiegen.', 'Verkäufe nehmen zu.', 'Zukäufe stützen.', 'Longs werden aufgelöst.', 'Shorts are covered.', 'Sie sollten warten.', 'Warten sollten Sie.', 'SIE SOLLTEN warten.', 'You should hold back.', 'Der Kaufdruck steigt, jetzt kaufen.'])
    assert.equal(plainSentence(s), null, s)
  for (const s of ['The long-term trend is intact.', 'Short-term momentum fades.', 'Die Kaufkraft sinkt.', 'Der Kaufdruck lässt nach.', 'Der Verkaufsdruck steigt.', 'Buying pressure fades.', 'Selling pressure grows.', 'The move lasts longer.', 'Swings get shorter.'])
    assert.equal(plainSentence(s), s, s)
})

// The review's probes (I1: advice that got through, M1: risk sentences that were dropped) plus the ruled words.
const DROP = [
  'Anleger sollten abwarten.', 'Investors should stay on the sidelines.', 'Man sollte jetzt einsteigen.', 'Jetzt aussteigen.', 'Steig jetzt ein.',
  'Gewinne mitnehmen ist ratsam.', 'Positionen abbauen.', 'Accumulate on dips.', 'Halten Sie die Aktie.', 'Hold the stock.',
  'Ein guter Einstieg ist möglich.', 'Der Ausstieg drängt sich auf.', 'Das sollte man beachten.',
  // "Sollten" for "falls" passes (KEEP), never as advice: to the reader or investors, as a question, or with an action word behind it.
  'Sollten Sie investiert sein, ist Vorsicht ratsam.', 'Sollte man warten, bis sich das klärt?', 'Sollten Anleger warten, bis sich das klärt?', 'Sollte dein Depot viel Technik enthalten, wächst das Risiko.',
  'Sollte der Kurs fallen, kaufen.', 'Sollten die Zinsen steigen, sollten Anleger warten.', 'Da die Zinsen steigen, sollte der Anteil sinken.', 'Should you be invested, be careful.', 'Should the price fall, buy.', 'Should rates rise, investors should wait.',
  // An abbreviation's dot opens no sentence; the reader may stand anywhere in it.
  'Aktien der Apple Inc. sollten gemieden werden, weil das Risiko hoch ist.', 'Shares of Apple Inc. should be avoided, as the risk is high.',
  'Sollten die Anleger warten, bis sich das klärt?', 'Sollten vorsichtige Anleger warten, bis sich das klärt, sinkt das Risiko.', 'Should existing holders wait, or act?',
  'Sollte der Kurs fallen, lieber abwarten.', 'Should the price fall, take profits.',
  'Jetzt kaufen.', 'Kaufen Sie die Aktie.', 'Konsumenten kaufen weniger, jetzt kaufen.', 'Als Kunden kaufen Sie jetzt.', 'A sell-off is coming, sell now.',
  'Steigen Sie jetzt ein.', 'Steigen Sie aus.', 'Steige jetzt aus.', 'Bauen Sie Positionen ab.', 'Warten Sie ab.', 'Der Trend ist stabil, sichern Sie Gewinne ab.'
]
const KEEP = [
  'A broad market sell-off could drag the stock down.', 'Ein Ausverkauf am Gesamtmarkt könnte den Kurs belasten.', 'Aktienrückkäufe stützen den Kurs.',
  'Buybacks support the price.', 'As long as rates stay high, the pressure remains.', 'So long as demand holds, the trend is intact.',
  'Earnings could fall short of expectations.', 'Sales keep falling short.', 'The company is short of cash.', 'Der Einkaufsmanagerindex fällt.',
  'Konsumenten kaufen weniger.', 'Verbraucher kaufen seltener Autos.', 'Trend und Risiko halten sich die Waage.', 'Der Kurs hält sich gut.', 'Prices hold up well.',
  'Die Kaufkraft sinkt.', 'Der Kaufdruck lässt nach.', 'Der Verkaufsdruck steigt.', 'Buying pressure fades.', 'Selling pressure grows.',
  'The long-term trend is intact.', 'Short-term momentum fades.', 'Der Kurs steigt seit Wochen.', 'Der Markteinstieg eines Konkurrenten droht.',
  'Der Kurs steigt auf ein neues Hoch.', 'Die Kurse steigen, die Umsätze auch.', 'Wenn sie die Prognose verfehlen, droht Druck.', 'Die Marktposition ist stark.', 'Das Unternehmen will Schulden abbauen.',
  // Word for word from Gemini Neon (AAPL, 24.12.): the panel lost its biggest risk.
  'Sollten höhere Kosten, anhaltend hohe Zinsen oder ungünstige Gerichts- und Zollentscheidungen das Vertrauen in das Wachstum erschüttern, könnte die Aktie deutlich nachgeben.',
  'Sollten die Zinsen steigen, leidet der Kurs.', 'Das Geschäft läuft gut. Sollte die Nachfrage sinken, könnte der Kurs fallen.', 'Should rates rise, the price could fall.',
  'Should weaker demand hit sales, the price could fall.', 'Sollte Siemens die Prognose senken, könnte der Kurs fallen.'
]

test('plainSentence refuses a text longer than any saved sentence, at once', () => {
  assert.equal(plainSentence('steig '.repeat(73)), 'steig '.repeat(73).trim())
  const start = performance.now()
  assert.equal(plainSentence('steig '.repeat(50_000)), null)
  assert.ok(performance.now() - start < 100)
})

test('plainSentence drop/keep table in DE and EN', () => {
  for (const s of DROP) assert.equal(plainSentence(s), null, s)
  for (const s of KEEP) assert.equal(plainSentence(s), s, s)
})

test('plainSentence drops any digit and spelled percent', () => {
  for (const s of ['Ein Rückschlag von ７２ Punkten.', 'Ein Rückschlag von ٧٢ Punkten.', 'Der Kurs könnte um zehn Prozent fallen.', 'A drop of ten percent is possible.', 'Ein Minus im Bereich von % ist drin.'])
    assert.equal(plainSentence(s), null, s)
  for (const s of ['Die Marge schrumpft.', 'Demand is weakening.']) assert.equal(plainSentence(s), s, s)
})

test('counterLine: same, changed with the short word of the draft, not possible', () => {
  both((l) => {
    const de = l === 'de'
    assert.equal(counterLine(rr('Overweight', 'Buy')), de ? 'Eine zweite Runde hat die Einschätzung hinterfragt und kam zum selben Ergebnis.' : 'A second round questioned the assessment and reached the same result.')
    assert.equal(counterLine(rr('Hold', 'Buy')), de ? 'Eine zweite Runde hat die Einschätzung hinterfragt und sie geändert (vorher: eher steigend).' : 'A second round questioned the assessment and changed it (before: leaning up).')
    assert.equal(counterLine(rr('Buy', 'Hold')), de ? 'Eine zweite Runde hat die Einschätzung hinterfragt und sie geändert (vorher: keine klare Richtung).' : 'A second round questioned the assessment and changed it (before: no clear direction).')
    assert.equal(counterLine(rr('Buy', 'Sell')), de ? 'Eine zweite Runde hat die Einschätzung hinterfragt und sie geändert (vorher: eher fallend).' : 'A second round questioned the assessment and changed it (before: leaning down).')
    const none = de ? 'Gegenprüfung nicht möglich.' : 'Counter-review not possible.'
    assert.equal(counterLine(rr('Buy', null)), none)
    assert.equal(counterLine(rr('Buy', 'Buy'), 'timeout'), none)
    // Two unknown values must not read as "same result".
    assert.equal(counterLine(rr('Foo' as RatingResult['final'], 'Bar' as RatingResult['final'])), none)
  })
})

const entry = (id: string, rating: BookEntry['rating'], version: 1 | 2 = BOOK_VERSION): BookEntry => ({
  id, book: 'live', symbol: 'AAPL', asOf: 1, decidedAt: 1, baseTime: 1, timeZone: 'UTC', rating, draft: null, horizon: null,
  reason: '', provider: 'anthropic', model: 'm', source: 's', bench: null, benchSource: null,
  basis: { methods: ['technical'], parts: [], version }, appVersion: '1'
})
const settle = (id: string, h: 5 | 20, ret: number, excess: number | null): BookSettlement => ({ id, h, entryTime: 1, entry: 1, exitTime: 2, exit: 2, ret, benchRet: null, excess })
const book = (entries: BookEntry[], settled: BookSettlement[]): BookData => ({ entries, settled, dropped: [], lessons: {} })

test('tally counts only v2 entries with a 20-day settlement', () => {
  const b = book(
    [entry('a', 'Buy'), entry('b', 'Sell'), entry('c', 'Hold'), entry('d', 'Buy', 1), entry('e', 'Buy')],
    [settle('a', 20, 1, 1), settle('b', 20, -1, -1), settle('c', 20, 0, 0), settle('d', 20, 1, 1), settle('e', 5, 1, 1)]
  )
  assert.deepEqual(tally(b), { settled: 3, up: 1, down: 1, enough: false })
  const many = book(
    Array.from({ length: 40 }, (_, i) => entry(`x${i}`, i < 20 ? 'Buy' : 'Sell')),
    Array.from({ length: 40 }, (_, i) => settle(`x${i}`, 20, 1, 1))
  )
  assert.deepEqual(tally(many), { settled: 40, up: 20, down: 20, enough: true })
})

test('tallyLine in DE and EN', () => {
  both((l) => {
    const de = l === 'de'
    assert.equal(tallyLine({ settled: 3, up: 1, down: 1, enough: false }), de ? 'Noch zu wenige abgerechnete Einschätzungen (3), um etwas zu sagen.' : 'Still too few settled assessments (3) to say anything.')
    assert.equal(tallyLine({ settled: 40, up: 20, down: 20, enough: true }), de ? '40 Einschätzungen abgerechnet – Auswertung im Reiter Buch.' : '40 assessments settled – results in the Book tab.')
  })
})

test('directionSummary: means per direction, v2 and 20 days only', () => {
  const b = book(
    [entry('a', 'Buy'), entry('b', 'Overweight'), entry('c', 'Sell'), entry('d', 'Buy', 1)],
    [settle('a', 20, 2, 1), settle('b', 20, 4, null), settle('c', 20, -3, -2), settle('d', 20, 99, 99)]
  )
  assert.deepEqual(directionSummary(b), [
    { dir: 'up', n: 2, ret: 3, excess: 1, nExcess: 1 },
    { dir: 'down', n: 1, ret: -3, excess: -2, nExcess: 1 }
  ])
  assert.equal(directionSummary(book([entry('a', 'Hold')], [settle('a', 20, 1, null)]))[0].excess, null)
})

test('placeOf names the place only in a list with runs of both', () => {
  const [own, pc] = [{ from: 'phone' }, {}] as NewAnalysis[]
  both((lang) => {
    const of = placeOf([own, pc])
    assert.deepEqual([of(own), of(pc)], [lang === 'de' ? ' · Handy' : ' · Phone', ' · PC'])
  })
  for (const l of [[own], [pc]]) assert.equal(placeOf(l)(l[0]), '')
  // The PC names only what came from a phone.
  both((lang) => assert.deepEqual([own, pc].map(takenOver), [lang === 'de' ? ' · vom Handy' : ' · from phone', '']))
})

test('shownFor after a symbol switch', () => {
  const an = (id: string, symbol: string, createdAt: number): NewAnalysis =>
    ({ id, method: 'rating', symbols: [symbol], createdAt, ratingVersion: BOOK_VERSION, rating: rr('Buy', null) }) as NewAnalysis
  const fin = an('f', 'AAPL', 5)
  const saved = [an('o', 'AAPL', 1), an('n', 'AAPL', 9), an('m', 'MSFT', 20), { ...an('t', 'AAPL', 30), method: 'technical' } as NewAnalysis]
  assert.deepEqual(shownFor('AAPL', fin, saved), { shown: fin, newest: fin })
  assert.equal(shownFor('AAPL', null, saved).shown?.id, 'n')
  assert.equal(shownFor('AAPL', fin, []).shown?.id, 'f')
  // finished run belongs to the old symbol, saved list too: nothing shown
  assert.deepEqual(shownFor('TSLA', fin, saved), { shown: null, newest: null })
  assert.equal(shownFor('MSFT', fin, saved).shown?.id, 'm')
})

test('holdShown: a rating a phone hands over while the panel is read does not take the place of the shown one', () => {
  const an = (id: string, extra: Partial<NewAnalysis> = {}) => ({ id, method: 'rating', symbols: ['AAPL'], ratingVersion: BOOK_VERSION, rating: rr('Buy', null), ...extra }) as NewAnalysis
  const ids = (l: NewAnalysis[]) => l.map((a) => a.id)
  const late = (id: string, gotAt: number, extra: Partial<NewAnalysis> = {}) => an(id, { from: 'phone', gotAt, ...extra })
  const own = an('own')
  assert.deepEqual(ids(holdShown([late('new', 200), late('before', 50), own], 100)), ['before', 'own'])
  // From now on, as after a pick of the newest.
  assert.deepEqual(ids(holdShown([late('new', 200), own], 300)), ['new', 'own'])
  // Nothing was shown: the first to arrive is, and stays when more come.
  assert.deepEqual(ids(holdShown([late('new', 200), an('other', { method: 'technical' })], 100)), ['new', 'other'])
  assert.deepEqual(ids(holdShown([late('newer', 300), late('new', 200)], 100)), ['new'])
  // One without a usable assessment was never shown: it holds back nothing.
  const useless = an('useless', { rating: undefined })
  assert.deepEqual(ids(holdShown([late('new', 200), useless], 100)), ['new', 'useless'])
  assert.deepEqual(holdShown([], 100), [])
})

test('shownFor keeps the newest run with a headline and names the newest without one', () => {
  const an = (id: string, createdAt: number, extra: Partial<NewAnalysis>): NewAnalysis =>
    ({ id, method: 'rating', symbols: ['AAPL'], createdAt, ratingVersion: BOOK_VERSION, rating: rr('Hold', null), ...extra }) as NewAnalysis
  const good = an('g', 1, {})
  const noLine = an('x', 5, { rating: undefined })
  const v1 = an('v', 3, { ratingVersion: undefined })
  // A finished run without a rating line: the earlier one stays shown, the finished one is the newest.
  assert.deepEqual(shownFor('AAPL', noLine, [good, v1]), { shown: good, newest: noLine })
  // The same from the saved list alone (an old v1 run is no headline either).
  assert.deepEqual(shownFor('AAPL', null, [good, v1]), { shown: good, newest: v1 })
  // No run with a headline at all.
  assert.deepEqual(shownFor('AAPL', noLine, [v1]), { shown: null, newest: noLine })
  // After a symbol switch neither counts.
  assert.deepEqual(shownFor('MSFT', noLine, [good, v1]), { shown: null, newest: null })
})

test('runsInView: in replay only replay runs up to the replay time', () => {
  const an = (id: string, asOf: number, replay?: true): NewAnalysis =>
    ({ id, method: 'rating', symbols: ['AAPL'], createdAt: asOf, asOf, ratingVersion: BOOK_VERSION, rating: rr('Buy', null), ...(replay && { replay }) }) as NewAnalysis
  const live = an('l', 50)
  const r100 = an('a', 100, true)
  const r200 = an('b', 200, true)
  assert.deepEqual(runsInView([live, r100, r200], 150), { listed: [r100], forHeadline: [r100] })
})

test('runsInView: outside replay a replay run is listed but never the headline', () => {
  const live = { id: 'l', method: 'rating', symbols: ['AAPL'], createdAt: 1, asOf: 1 } as NewAnalysis
  const rep = { ...live, id: 'r', createdAt: 2, asOf: 2, replay: true } as NewAnalysis
  assert.deepEqual(runsInView([live, rep], undefined), { listed: [live, rep], forHeadline: [live] })
})

test('runsInView: a replay run finished after the replay ended is no headline', () => {
  const fin = { id: 'r', method: 'rating', symbols: ['AAPL'], createdAt: 2, asOf: 2, replay: true, ratingVersion: BOOK_VERSION, rating: rr('Buy', null) } as NewAnalysis
  const { forHeadline } = runsInView([fin], undefined)
  // The panel sends the finished run through the same rule before shownFor.
  const finished = forHeadline.find((a) => a.id === fin.id) ?? null
  assert.equal(shownFor('AAPL', finished, forHeadline).shown, null)
})

test('shownFor in replay: the latest cut-off leads, not the newest run', () => {
  const an = (id: string, asOf: number, createdAt: number): NewAnalysis =>
    ({ id, method: 'rating', symbols: ['AAPL'], createdAt, asOf, replay: true, ratingVersion: BOOK_VERSION, rating: rr('Buy', null) }) as NewAnalysis
  const dec10 = an('d10', 100, 1)
  const dec05 = an('d05', 50, 2)
  assert.equal(shownFor('AAPL', null, [dec05, dec10], true).shown?.id, 'd10')
  assert.equal(shownFor('AAPL', dec05, [dec10], true).newest?.id, 'd10')
  // Same cut-off: the newer run wins; outside replay the newest run still leads.
  assert.equal(shownFor('AAPL', null, [an('a', 100, 1), an('b', 100, 2)], true).shown?.id, 'b')
  assert.equal(shownFor('AAPL', null, [dec05, dec10]).shown?.id, 'd05')
})

test('replayAsk: a question for cloud providers, null for local ones', () => {
  both((l) => {
    assert.equal(
      replayAsk('anthropic', 'claude-opus-5-5', 'Kosten nicht bekannt'),
      l === 'de'
        ? 'Replay-Analyse starten? Das ist nur ein Backtest, kostet mit Claude (Anthropic) aber echtes Geld (Kosten nicht bekannt).'
        : 'Start replay analysis? It is only a backtest, but costs real money with Claude (Anthropic) (Kosten nicht bekannt).'
    )
    assert.equal(replayAsk('ollama', 'qwen3:8b', 'x'), null)
    assert.equal(replayAsk('lmstudio', 'x', 'x'), null)
    // Ollama also passes on to its cloud, which costs money.
    assert.match(replayAsk('ollama', 'gpt-oss:120b-cloud', 'x') ?? '', /Ollama \(Cloud\)/)
  })
})

test('dataNote says where the data goes: a provider, a cloud behind Ollama, or the address of the local server', () => {
  both((l) => {
    const de = l === 'de'
    assert.equal(dataNote('anthropic', 'claude-opus-5-5'), de ? 'Das Symbol, die gesammelten Daten und frühere Ergebnisse gehen an Claude (Anthropic).' : 'The symbol, the collected data and earlier results go to Claude (Anthropic).')
    assert.match(dataNote('ollama', 'gpt-oss:120b-cloud', 'http://localhost:11434'), de ? /gehen an Ollama \(Cloud\)/ : /go to Ollama \(Cloud\)/)
    // The server may stand on another machine: name it instead of claiming "on your computer".
    assert.match(dataNote('lmstudio', 'x', 'http://192.0.2.7:1234'), /http:\/\/192\.0\.2\.7:1234/)
    assert.match(dataNote('ollama', 'qwen3:8b'), /http:\/\/localhost:11434/)
  })
})

test('phoneShare counts what each table counts: results for a phone\'s ratings, and those a phone worked out', () => {
  const phone = (id: string, version?: 1): BookEntry => ({ ...entry(id, 'Buy'), from: 'phone', ...(version && { basis: { ...entry(id, 'Buy').basis, version } }) })
  const b = book(
    [entry('own', 'Buy'), phone('p'), phone('q'), phone('old', 1), phone('open')],
    [settle('own', 20, 1, 1), settle('p', 5, 1, 1), settle('p', 20, 1, 1), { ...settle('q', 20, 1, null), by: 'phone' }, { ...settle('q', 5, 1, null), by: 'phone' }, settle('old', 20, 1, 1)]
  )
  both((l) => {
    assert.equal(phoneShare(b, inDirections), l === 'de' ? 'davon 2 vom Handy, 1 vom Handy berechnet' : '2 of them from phone, 1 calculated on the phone')
    // Without an index only the 20-day result is in the table.
    assert.equal(phoneShare(b, inRatings), l === 'de' ? 'davon 4 vom Handy, 1 vom Handy berechnet' : '4 of them from phone, 1 calculated on the phone')
    assert.equal(phoneShare(book([phone('p')], [settle('p', 20, 1, 1)]), inDirections), l === 'de' ? 'davon 1 vom Handy' : '1 of them from phone')
  })
  assert.equal(phoneShare(book([entry('own', 'Buy'), phone('open')], [settle('own', 20, 1, 1)]), inRatings), null)
})

test('an entry a phone handed over late counts nowhere: its result may have been known', () => {
  const settled = (id: string) => ({ id, h: 20 as const, entryTime: 1, entry: 100, exitTime: 2, exit: 101, ret: 1, benchRet: 0, excess: 1 })
  const [mine, late] = [entry('2026-01-01_1', 'Buy'), { ...entry('2026-01-02_2', 'Buy'), from: 'phone' as const, gotAt: 9e15 }]
  const b = book([mine, late], [settled(mine.id), settled(late.id)])
  assert.equal(tally(b).settled, 1)
  assert.equal(directionSummary(b)[0].n, 1)
  assert.equal(bookSummary(b.entries, b.settled)[0].n20, 1)
  assert.equal(phoneShare(b, inDirections), null)
  assert.equal(phoneShare(b, inRatings), null)
})
