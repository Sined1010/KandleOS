import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang, setLang, t } from '../i18n.ts'
import { isGap, type Daily } from './asof.ts'
import { newSheet, sheetBlock } from './facts.ts'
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
  const error = (drift: number) => run(daily(600), drift).s.facts.filter((x) => ERROR_LABEL.test(x.label))
  // The closes rise steadily: a model that rises with them is nearer than "unchanged", one that falls is further off.
  for (const [drift, word] of [[0.0005, 'smaller'], [-0.001, 'larger']] as const) {
    const [f, ...more] = error(drift)
    assert.ok(f && !more.length, `${drift}: ${f?.label}`)
    assert.equal(f.label, `Forecast error in backtests, ${word} than with “price stays the same” by`)
    // One decimal of the value itself: 0.49 % reads 0.5 %, not 0 %.
    assert.ok(f.value! > 0 && f.text === `${f.value!.toFixed(1)} %`, String(f.text))
  }
  const flat: Daily = { ...daily(600), candles: daily(600).candles.map((c) => ({ ...c, open: 100, high: 100, low: 100, close: 100 })) }
  const r = run(flat, 0)
  assert.ok(!r.s.facts.some((x) => ERROR_LABEL.test(x.label)))
  assert.ok(r.s.gaps.some((g) => g.what === t('Prognosefehler gegenüber „Kurs bleibt gleich“')))
  assert.ok(!/NaN|Infinity/.test(sheetBlock(r.s)))
}))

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
    assert.ok(!s.notes.some((n) => /No settled forecasts/.test(n)))
  }))

test('no record notes it', () =>
  inLang('en', () => {
    const { s } = run(daily(600), 0)
    assert.ok(s.notes.some((n) => /No settled forecasts/.test(n)))
  }))
