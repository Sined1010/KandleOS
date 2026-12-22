import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang, setLang, t } from '../i18n.ts'
import { isGap, type Daily } from './asof.ts'
import { limitList, newSheet, sheetBlock } from './facts.ts'
import { fillScenarios, scenarioPlan } from './scenarios.ts'

const START = Date.UTC(2023, 0, 1) / 1000
const daily = (n: number): Daily => ({
  symbol: 'BTCUSDT',
  candles: Array.from({ length: n }, (_, i) => {
    const close = 100 + i * 0.1
    return { time: START + i * 86400, open: close, high: close, low: close, close, volume: 1 }
  }),
  currency: 'USDT',
  source: 'Binance'
})
const ERROR_LABEL = /^Forecast error in backtests/
const asOfAfter = (n: number) => START + n * 86400
// Quantile k of a step: base * (1 + (k - 10) * spread + drift), rising with k.
const fake = (base: number, steps: number, drift = 0, spread = 0.01): number[][] =>
  Array.from({ length: steps }, (_, i) => Array.from({ length: 21 }, (_, k) => base * (1 + drift * (i + 1) + (k - 10) * spread)))
// Runs the test in one language and restores the previous one.
const inLang = (lang: 'de' | 'en', fn: () => void) => {
  const before = getLang()
  setLang(lang)
  try {
    fn()
  } finally {
    setLang(before)
  }
}
const run = (d: Daily, drift: number, record: Parameters<typeof fillScenarios>[4]['record'] = null, calibrate = false, pastSpread = 0.01) => {
  const plan = scenarioPlan(d, asOfAfter(d.candles.length))
  assert.ok(!isGap(plan))
  const base = d.candles[d.candles.length - 1].close
  const out = plan.series.map((_, k) => (k === 0 ? fake(base, plan.steps, drift) : fake(plan.closes[plan.cutoffs[k - 1] - 1], plan.steps, drift, pastSpread)))
  const s = newSheet('technical', [d.symbol], asOfAfter(d.candles.length), 'en')
  fillScenarios(s, d, plan, out, { calibrate, record })
  return { s, plan }
}

test('a running bar never reaches the model', () => {
  const d = daily(600)
  const asOf = asOfAfter(599) + 3600 // the last bar's day is not over
  const plan = scenarioPlan(d, asOf)
  assert.ok(!isGap(plan))
  assert.ok(plan.series[0].length <= 599)
  assert.equal(plan.series[0][plan.series[0].length - 1], d.candles[598].close)
})

test('short history is a gap', () => {
  assert.ok(isGap(scenarioPlan(daily(20), asOfAfter(20))))
})

test('no backtests below 512 + steps bars', () => inLang('en', () => {
  const d = daily(200)
  const plan = scenarioPlan(d, asOfAfter(200))
  assert.ok(!isGap(plan))
  assert.equal(plan.cutoffs.length, 0)
  const s = newSheet('technical', ['BTCUSDT'], asOfAfter(200), 'en')
  fillScenarios(s, d, plan, [fake(110, plan.steps)], { calibrate: true, record: null })
  assert.ok(s.gaps.some((g) => g.what === 'Backtests'))
}))

test('scenario facts at 5, 20 and the end', () =>
  inLang('en', () => {
    const { s, plan } = run(daily(600), 0.001)
    assert.equal(plan.steps, 64)
    assert.ok(plan.cutoffs.length > 0)
    for (const h of [5, 20, 64]) {
      const f = (w: string) => s.facts.find((x) => x.label === `${w} scenario after ${h} trading days`)
      assert.ok(f('Bear') && f('Base') && f('Bull'), `horizon ${h}`)
      assert.ok(f('Bear')!.value < f('Base')!.value && f('Base')!.value < f('Bull')!.value)
    }
    const by = (label: string) => s.facts.find((x) => x.label === t(label))
    const band = by('Wahrscheinlichkeit, dass der Kurs im Band Bär bis Bulle endet (laut Modell)')
    assert.ok(band && band.value === 80 && band.unit === 'pct')
    const runs = by('Rückblick-Tests')
    assert.ok(runs && runs.unit === 'count' && runs.value === plan.cutoffs.length)
    assert.ok(by('Anteil echter Schlusskurse im Band bei Rückblick-Tests'))
    assert.ok(s.facts.some((x) => ERROR_LABEL.test(x.label)))
    assert.ok(!/NaN|Infinity/.test(sheetBlock(s)))
  }))

// Qwen, 21.12.: "Accuracy against “price stays the same”: 17.4 %" was read as a poor hit rate; it meant a 17.4 % smaller error.
test('the error against "unchanged" says smaller or larger in its label and has no sign, with one decimal; a flat history gives a gap', () => inLang('en', () => {
  // A model that forecasts this share of every real move misses the rest: 0.6 of it leaves 40 % of the error of "unchanged".
  const error = (share: number) => {
    const d = daily(600)
    const plan = scenarioPlan(d, asOfAfter(600))
    assert.ok(!isGap(plan))
    const past = plan.cutoffs.map((c) => Array.from({ length: plan.steps }, (_, i) => Array<number>(21).fill(plan.closes[c - 1] + share * (plan.closes[c + i] - plan.closes[c - 1]))))
    const s = newSheet('technical', [d.symbol], asOfAfter(600), 'en')
    fillScenarios(s, d, plan, [fake(plan.closes.at(-1)!, plan.steps), ...past], { calibrate: false, record: null })
    return s.facts.filter((x) => ERROR_LABEL.test(x.label)).map((f) => `${f.label}: ${f.text}`)
  }
  assert.deepEqual(error(0.6), ['Forecast error in backtests, smaller than with “price stays the same” by: 60.0 %'])
  assert.deepEqual(error(-0.25), ['Forecast error in backtests, larger than with “price stays the same” by: 25.0 %'])
  // One decimal: 0.4 % does not read "0 %".
  assert.deepEqual(error(-0.004), ['Forecast error in backtests, larger than with “price stays the same” by: 0.4 %'])
  const flat: Daily = { ...daily(600), candles: daily(600).candles.map((c) => ({ ...c, open: 100, high: 100, low: 100, close: 100 })) }
  const r = run(flat, 0)
  assert.ok(!r.s.facts.some((x) => ERROR_LABEL.test(x.label)))
  assert.ok(r.s.gaps.some((g) => g.what === t('Prognosefehler gegenüber „Kurs bleibt gleich“')))
  assert.ok(!/NaN|Infinity/.test(sheetBlock(r.s)))
}))

// JPM, 21.12.: good backtests were called weak because nothing had been settled yet; the code gives the verdict, not the model.
test('the verdict on the backtests: good, weak or too few, never from missing settled forecasts', () => inLang('en', () => {
  const verdict = (share: number, spread: number, bars = 512 + 64 * 11, calibrate = false) => {
    const d = daily(bars)
    const plan = scenarioPlan(d, asOfAfter(bars))
    assert.ok(!isGap(plan))
    const past = plan.cutoffs.map((c) => Array.from({ length: plan.steps }, (_, i) => Array.from({ length: 21 }, (_, k) => plan.closes[c - 1] + share * (plan.closes[c + i] - plan.closes[c - 1]) + (k - 10) * spread)))
    const s = newSheet('technical', [d.symbol], asOfAfter(bars), 'en')
    fillScenarios(s, d, plan, [fake(plan.closes.at(-1)!, plan.steps), ...past], { calibrate, record: null })
    assert.ok(s.notes.includes('No settled forecasts in the archive yet'))
    return s.notes.filter((n) => /^Verdict on the backtests/.test(n))
  }
  assert.deepEqual(verdict(0.6, 1), ['Verdict on the backtests: good'])
  assert.deepEqual(verdict(0.6, 0.0001), ['Verdict on the backtests: weak'], 'band too narrow')
  assert.deepEqual(verdict(0.6, 0.0001, 512 + 64 * 20, true), ['Verdict on the backtests: good'], 'the stretched band is the one shown, so it is the one judged')
  // The stretched band is tried on the newer half of the tests only, so that half must reach the minimum.
  assert.deepEqual(verdict(0.6, 0.0001, 512 + 64 * 19, true), ['Verdict on the backtests: too few to judge'], 'only 9 of 19 tests tried the stretched band')
  assert.deepEqual(verdict(-0.25, 5, undefined, true), ['Verdict on the backtests: weak'], 'the error is measured on all 11 tests, stretched band or not')
  assert.deepEqual(verdict(0.02, 5), ['Verdict on the backtests: mixed'], 'a wide band and hardly better than unchanged')
  assert.deepEqual(verdict(-0.25, 5), ['Verdict on the backtests: weak'], 'larger error than unchanged')
  assert.deepEqual(verdict(0.6, 1, 512 + 64 * 9), ['Verdict on the backtests: too few to judge'])
  const flat: Daily = { ...daily(1300), candles: daily(1300).candles.map((c) => ({ ...c, open: 100, high: 100, low: 100, close: 100 })) }
  assert.ok(!run(flat, 0).s.notes.some((n) => /^Verdict on the backtests/.test(n)), 'nothing to compare with')
}))

test('that the forecast rests only on past closes is printed under the report by code', () => {
  for (const [lang, line] of [['en', 'The forecast (Chronos-2) rests only on past closing prices, not on news or company data'], ['de', 'Die Prognose (Chronos-2) beruht nur auf früheren Schlusskursen, nicht auf Nachrichten oder Firmendaten']] as const)
    inLang(lang, () => {
      const { s } = run(daily(600), 0)
      assert.ok(s.notes.includes(line))
      assert.ok(limitList(s)?.includes('- ' + line), String(limitList(s)))
    })
})

test('backtest series end at the close before their cutoff', () => {
  const plan = scenarioPlan(daily(600), asOfAfter(600))
  assert.ok(!isGap(plan))
  plan.cutoffs.forEach((c, i) => assert.equal(plan.series[i + 1].at(-1), plan.closes[c - 1]))
})

test('calibration widens too narrow bands', () =>
  inLang('en', () => {
    const width = (calibrate: boolean) => {
      const { s } = run(daily(600), 0, null, calibrate, 0.0001)
      const f = (label: string) => s.facts.find((x) => x.label === label)!
      return { s, span: f('Bull scenario after 64 trading days').value - f('Bear scenario after 64 trading days').value }
    }
    const raw = width(false)
    const cal = width(true)
    const factor = cal.s.facts.find((x) => x.label === t('Band-Faktor aus Rückblick-Tests'))
    assert.ok(factor && factor.value !== 1)
    assert.ok(cal.span > raw.span)
    assert.ok(!raw.s.facts.some((x) => x.label === t('Band-Faktor aus Rückblick-Tests')))
  }))

// Review 22.12.: "20 tests" beside a share that only the newer 10 gave.
test('the share of a stretched band names the newer half it comes from', () => inLang('en', () => {
  const share = (calibrate: boolean, bars: number) => run(daily(bars), 0, null, calibrate, 0.0001).s.facts.map((f) => f.label).filter((l) => /^Share of real closes/.test(l))
  assert.deepEqual(share(true, 512 + 64 * 20), ['Share of real closes inside the band in the newer half of the backtests'])
  assert.deepEqual(share(false, 512 + 64 * 20), ['Share of real closes inside the band in backtests'])
  assert.deepEqual(share(true, 512 + 64 * 9), ['Share of real closes inside the band in backtests'], 'below 10 tests the share comes from all of them')
}))

test('direction note comes from trend()', () =>
  inLang('en', () => {
    const { s } = run(daily(600), 0.05)
    assert.ok(s.notes.some((n) => /rising/.test(n)))
  }))

test('an archive record gives its count and band share', () =>
  inLang('en', () => {
    const bands = (in80: number) => ({ in50: 0, in80, in90: 0 })
    const record = { key: 'BTCUSDT|1D|64', settled: 8, independent: 2, lastIndependentEnd: 0, sum: { err: 0, naive: 0, dir: 0, raw: bands(0), shown: bands(6) }, chance: [] }
    const { s } = run(daily(600), 0, record)
    const by = (label: string) => s.facts.find((x) => x.label === t(label))
    assert.equal(by('Abgerechnete Prognosen im Archiv')?.value, 8)
    assert.equal(by('Anteil echter Schlusskurse im Band (Archiv)')?.value, 75)
    assert.ok(s.notes.includes('Verdict on the settled forecasts: too few to judge'))
    const settled = (n: number, in80: number, err: number) => run(daily(600), 0, { ...record, settled: n, independent: n, sum: { ...record.sum, err, naive: 1, shown: bands(in80) } }).s.notes.find((x) => /^Verdict on the settled/.test(x))
    assert.equal(settled(12, 10, 0.8), 'Verdict on the settled forecasts: good')
    assert.equal(settled(12, 5, 0.8), 'Verdict on the settled forecasts: weak')
    assert.equal(settled(12, 10, 1.2), 'Verdict on the settled forecasts: weak')
    assert.ok(!s.notes.some((n) => /No settled forecasts/.test(n)))
  }))

test('no record notes it', () =>
  inLang('en', () => {
    const { s } = run(daily(600), 0)
    assert.ok(s.notes.some((n) => /No settled forecasts/.test(n)))
  }))
