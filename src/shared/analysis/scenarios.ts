// Price scenarios (bear/base/bull) from Chronos-2 output as fact-sheet facts. Pure: the model call lives in main.
import { wall } from '../calendar.ts'
import { backtest, bandScale, checkCutoffs, probabilityAbove, Q, scaleBands, trend } from '../forecast.ts'
import { summaryKey, type SummaryRow } from '../archive.ts'
import { t } from '../i18n.ts'
import { FORECAST_MIN_BARS, forecastSteps } from '../types.ts'
import { finishedDaily, type Daily, type Gap } from './asof.ts'
import { addFact, limitNote, type FactSheet } from './facts.ts'

/** Backtests behind the scenarios, as many as the history allows. */
export const SCENARIO_RUNS = 30
/** Fewer forecasts give no verdict (the forecast window calls fewer than 10 too few, too). */
const MIN_RUNS = 10
/** Good from this share of closes inside the band: the model claims 80 %, but about ten tests scatter widely around that. */
const MIN_INSIDE = 0.7
/** Good only with an error at least this much smaller than with "price stays the same". */
const MIN_SKILL = 0.05
/** The model reads at most this much history. */
export const CONTEXT = 2048

/** `series[0]` is the live context, then one per backtest (as in dailyForecast); `groups` keep each in its own call. */
export interface ScenarioPlan {
  closes: number[]
  steps: number
  cutoffs: number[]
  series: number[][]
  groups: number[]
  key: string
}

export function scenarioPlan(d: Daily, asOf: number): ScenarioPlan | Gap {
  // Second guard of the cut-off: a bar still moving must never reach the model.
  const candles = finishedDaily(d.candles, d.symbol, d.timeZone, asOf)
  const n = candles.length
  if (n < FORECAST_MIN_BARS) return { what: t('Kurs-Szenarien'), reason: t('zu wenig Kurse ({n})', { n: String(n) }) }
  const closes = candles.map((c) => c.close)
  const steps = forecastSteps('1D', n, 64)
  // The last bar is finished here, so n and not n - 1 as in the chart.
  const cutoffs = checkCutoffs(n, steps, SCENARIO_RUNS)
  return {
    closes,
    steps,
    cutoffs,
    series: [closes.slice(-CONTEXT), ...cutoffs.map((c) => closes.slice(Math.max(0, c - CONTEXT), c))],
    groups: [0, ...cutoffs.map((_, k) => k + 1)],
    key: summaryKey({ symbol: d.symbol, timeframe: '1D', steps: new Array(steps) })
  }
}

// The verdict comes from code: models called good backtests weak because nothing had been settled yet.
// `insideRuns`: the runs behind `inside`; a larger error over enough runs stays weak even when these are too few.
function verdict(runs: number, inside: number, skill: number, insideRuns = runs): string {
  if (runs < MIN_RUNS) return t('zu wenige für ein Urteil')
  if (skill < 0) return t('schwach')
  if (insideRuns < MIN_RUNS) return t('zu wenige für ein Urteil')
  if (inside < MIN_INSIDE) return t('schwach')
  return skill >= MIN_SKILL ? t('gut') : t('gemischt')
}

export function fillScenarios(
  s: FactSheet,
  d: Daily,
  plan: ScenarioPlan,
  out: number[][][],
  opts: { calibrate: boolean; record: SummaryRow | null }
): void {
  const { closes, steps, cutoffs } = plan
  const last = d.candles.length ? finishedDaily(d.candles, d.symbol, d.timeZone, s.asOf).at(-1) : undefined
  const date = wall(last?.time ?? s.asOf, d.timeZone ?? 'UTC').date
  const at = { source: 'Chronos-2 (KandleOS)', date }
  const base = closes[closes.length - 1]
  const [live, ...past] = out
  const check = cutoffs.length ? backtest(closes, cutoffs, past, steps) : null
  const factor = opts.calibrate && cutoffs.length ? bandScale(closes, cutoffs, past, steps) : null
  const raw = live.slice(0, steps)
  const bands = factor === null ? raw : scaleBands(raw, factor)

  if (factor === null) s.notes.push(t('Bänder unkalibriert'))
  else addFact(s, { label: t('Band-Faktor aus Rückblick-Tests'), value: factor, unit: 'ratio', ...at })
  addFact(s, { label: t('Wahrscheinlichkeit, dass der Kurs im Band Bär bis Bulle endet (laut Modell)'), value: 80, unit: 'pct', digits: 0, ...at })
  addFact(s, { label: t('Prognose-Horizont'), value: steps, unit: 'count', ...at })

  for (const h of new Set([5, 20, steps].filter((x) => x <= steps))) {
    const q = bands[h - 1]
    const rows: [string, string, number][] = [
      [t('Bär-Szenario nach {h} Handelstagen', { h: String(h) }), t('Bär-Szenario nach {h} Handelstagen: Veränderung zum Schlusskurs', { h: String(h) }), q[Q.p10]],
      [t('Basis-Szenario nach {h} Handelstagen', { h: String(h) }), t('Basis-Szenario nach {h} Handelstagen: Veränderung zum Schlusskurs', { h: String(h) }), q[Q.median]],
      [t('Bulle-Szenario nach {h} Handelstagen', { h: String(h) }), t('Bulle-Szenario nach {h} Handelstagen: Veränderung zum Schlusskurs', { h: String(h) }), q[Q.p90]]
    ]
    for (const [label, change, value] of rows) {
      addFact(s, { label, value, unit: 'price', currency: d.currency, ...at })
      addFact(s, { label: change, value: (value / base - 1) * 100, unit: 'pct', ...at })
    }
  }

  const up = probabilityAbove(bands[steps - 1], base)
  addFact(s, { label: t('Wahrscheinlichkeit für einen höheren Schluss am Ende des Horizonts'), value: up * 100, unit: 'pct', digits: 0, ...at })
  const dir = trend(up)
  s.notes.push(dir === 'up' ? t('Richtung laut Modell: eher steigend') : dir === 'down' ? t('Richtung laut Modell: eher fallend') : t('Richtung laut Modell: keine klare Richtung'))

  if (check) {
    // With stretched bands their own check counts: the factor from the older half of the tests, tried on the newer half.
    const own = factor !== null ? check.calibration : null
    const inside = own?.calibrated ?? check.inside80
    const insideRuns = own ? Math.floor(check.runs / 2) : check.runs
    addFact(s, { label: t('Rückblick-Tests'), value: check.runs, unit: 'count', ...at })
    const share = own ? t('Anteil echter Schlusskurse im Band in der neueren Hälfte der Rückblick-Tests') : t('Anteil echter Schlusskurse im Band bei Rückblick-Tests')
    addFact(s, { label: share, value: inside * 100, unit: 'pct', digits: 0, ...at })
    // The label carries the direction: a bare "accuracy 17.4 %" was read as a hit rate. One decimal, so 0.49 % does not read "0 %".
    const larger = check.error > check.naiveError
    const label = larger ? t('Prognosefehler in Rückblick-Tests, größer als bei „Kurs bleibt gleich“ um') : t('Prognosefehler in Rückblick-Tests, kleiner als bei „Kurs bleibt gleich“ um')
    if (check.naiveError > 0) {
      addFact(s, { label, value: Math.abs(1 - check.error / check.naiveError) * 100, unit: 'pct', digits: 1, ...at })
      s.notes.push(t('Urteil zu den Rückblick-Tests: {verdict}', { verdict: verdict(check.runs, inside, 1 - check.error / check.naiveError, insideRuns) }))
    } else s.gaps.push({ what: t('Prognosefehler gegenüber „Kurs bleibt gleich“'), reason: t('Kurs in den Rückblick-Tests unverändert') })
  } else s.gaps.push({ what: t('Rückblick-Tests'), reason: t('Zu wenig Kursgeschichte für Rückblick-Tests') })

  if (opts.record) {
    const { settled, independent, sum } = opts.record
    addFact(s, { label: t('Abgerechnete Prognosen im Archiv'), value: settled, unit: 'count', ...at })
    addFact(s, { label: t('Anteil echter Schlusskurse im Band (Archiv)'), value: (sum.shown.in80 / settled) * 100, unit: 'pct', digits: 0, ...at })
    s.notes.push(t('Urteil zu den abgerechneten Prognosen: {verdict}', { verdict: verdict(independent, sum.shown.in80 / settled, sum.naive > 0 ? 1 - sum.err / sum.naive : 0) }))
  } else s.notes.push(t('Noch keine abgerechneten Prognosen im Archiv'))
  // Printed under the report by code, too: a reader must know it even when the model leaves it out.
  limitNote(s, t('Die Prognose (Chronos-2) beruht nur auf früheren Schlusskursen, nicht auf Nachrichten oder Firmendaten'))
}
