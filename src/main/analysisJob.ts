// The own-analysis run on the PC as one job, for the window and a paired phone alike (as agentsJob for TradingAgents).
import { t } from '../shared/i18n.ts'
import type { MethodId } from '../shared/analysis/coverage.ts'
import type { NewAnalysis, RunRequest, Step } from './analysisRun.ts'

export interface AnalysisJob {
  started: number
  method: MethodId
  symbols: string[]
  step: Step
  /** 'pc' or the id of the phone that started it. */
  by: string
}
export interface AnalysisEnd {
  started: number
  symbol: string
  by: string
  id?: string
  folderId?: string
  error?: string
}

/** Whether a cancel means the run going on: the one that began at `started`, without it the window's own. A late one must not end the next run. */
export const isMeant = (running: { started: number; by: string } | null, started?: number): boolean =>
  !!running && (started === undefined ? running.by === 'pc' : running.started === started)

export function createJobs(now: () => number = Date.now) {
  let job: AnalysisJob | null = null
  let cancelled = false
  // The last few ends: a phone asking late must still find its own run after another one ran.
  let ends: AnalysisEnd[] = []
  return {
    /** Only one run at a time is the caller's lock; it keeps two begins out of the same millisecond. */
    begin(req: RunRequest, by: string): number {
      const started = now()
      cancelled = false
      job = { started, method: req.method, symbols: req.symbols, step: 'data', by }
      return started
    },
    step(s: Step): void {
      if (job) job = { ...job, step: s }
    },
    end(started: number, r: { a?: NewAnalysis; error?: string }): void {
      if (job?.started !== started) return
      const e: AnalysisEnd = { started, symbol: job.symbols[0], by: job.by }
      if (r.a) {
        e.id = r.a.id
        if (r.a.folderId) e.folderId = r.a.folderId
      } else e.error = r.error || t('Analyse abgebrochen')
      ends = [e, ...ends].slice(0, 10)
      job = null
    },
    /** Whether it stops the run (isMeant). In its last step a run asks no more: it ends with its result. */
    cancel(started?: number): boolean {
      if (!isMeant(job, started)) return false
      cancelled = true
      return job!.step !== 'check'
    },
    cancelled: (): boolean => cancelled,
    /** `now` is this clock, so a phone can show the duration whatever its own clock says. */
    view(started?: number): { running: AnalysisJob | null; last: AnalysisEnd | null; now: number } {
      return { running: job, last: (started === undefined ? ends[0] : ends.find((e) => e.started === started)) ?? null, now: now() }
    }
  }
}
