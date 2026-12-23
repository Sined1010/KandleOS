import { create } from 'zustand'
import type { NewAnalysis, Step } from '../../../main/analysisRun.ts'
import { runsInView } from '../../../shared/analysis/simple.ts'

/** The own analysis run as this window sees it. */
export interface AiRun {
  /** Started here and not ended yet; false for a run this window only hears of (it was reloaded during the run). */
  own: boolean
  /** The chart symbol the run was started for; '' for one not started here. */
  symbol: string
  step: Step | null
  cancelled: boolean
  /** How the last run ended, until the panel has shown it for its symbol. */
  ended: { symbol: string; error: string; cancelled: boolean; result?: NewAnalysis } | null
}

// A run outlives the panel: a tab or language switch rebuilds the chart and the panel while the run goes on.
export const useAiRun = create<AiRun>(() => ({ own: false, symbol: '', step: null, cancelled: false, ended: null }))

export const beginAiRun = (symbol: string): void => useAiRun.setState({ own: true, symbol, step: 'data', cancelled: false, ended: null })
/** A step from main or the phone; null: over. An own run ends with its result (endAiRun), which comes just after that null. */
export const stepAiRun = (step: Step | null): void => useAiRun.setState((s) => (s.own ? { step: step ?? s.step } : { step, symbol: '' }))
/** Takes the result, or the error text. A run that finished despite "Abbrechen" has a result and counts as done; one that may go on on the PC (`goesOn`) is not cancelled either. */
export const endAiRun = (end: NewAnalysis | string, goesOn = false): void =>
  useAiRun.setState((s) => ({ own: false, step: null, ended: typeof end === 'string' ? { symbol: s.symbol, error: end, cancelled: s.cancelled && !goesOn } : { symbol: s.symbol, error: '', cancelled: false, result: end } }))

/** False while the finished run must not show: a live one in replay, or one after the replay time. Its end waits until it may. */
export const endInView = (r: AiRun, replayTime: number | undefined): boolean => !r.ended?.result || runsInView([r.ended.result], replayTime).listed.length > 0

/** The sign on the chart while the panel is closed; null for none. Never a verdict. `other` is set for another symbol than the chart's. */
export function aiRunSign(r: AiRun, symbol: string, replayTime: number | undefined): { kind: 'running' | 'done' | 'failed'; other: string } | null {
  const kind = r.step ? 'running' : !r.ended || r.ended.cancelled ? null : r.ended.error ? 'failed' : 'done'
  if (!kind || !endInView(r, replayTime)) return null
  const of = r.step ? r.symbol : r.ended!.symbol
  const other = of === symbol ? '' : of
  // Opening it changes the symbol, which would end the replay.
  return replayTime !== undefined && other ? null : { kind, other }
}
