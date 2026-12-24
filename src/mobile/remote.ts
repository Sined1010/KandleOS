// The phone's side of "the PC computes" (Android Abschnitt 3), without Capacitor: trimming the forecast request,
// waiting for the model download and for an analysis that runs on the PC on its own. api.ts wires it to window.api.
import type { AgentsEnd, AgentsJob } from '../main/agents.ts'
import type { ModelState } from '../main/remoteOps.ts'
import type { usePcStatus } from '../renderer/src/lib/pcStatus.ts'
import { msg, t } from '../shared/i18n.ts'

export type Call = (op: string, args?: unknown, timeoutMs?: number) => Promise<unknown>
export type { AgentsEnd, AgentsJob }

const sleepMs = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms))
// The PC reads at most this many values per series (main/forecast.ts CONTEXT) and computes in float32 (~7 digits).
const CONTEXT = 2048

export const PC_LOST = msg('PC nicht erreichbar. Die Analyse läuft dort vielleicht weiter und kann Geld kosten.')

const onThePc = (text: string): Error => Object.assign(new Error(text), { goesOn: true })
/** The phone follows the run no more, but it may go on on the PC. */
export const goesOn = (e: unknown): boolean => (e as { goesOn?: boolean } | null)?.goesOn === true

/**
 * The app has seen the end of a run on the PC: the background check (AnalysisWorker.java) need not report it any more.
 * Behind another app nobody has seen it, so there the check goes on until this one is open again.
 */
export async function seenEnd(unwatch: () => Promise<unknown>): Promise<void> {
  const off = () => unwatch().then(() => {}, () => {})
  if (document.visibilityState !== 'hidden') return off()
  document.addEventListener('visibilitychange', () => void off(), { once: true })
}

export interface PcRun {
  /** Never reaches another PC paired meanwhile (linkClient.ts `only`). */
  call: Call
  /** Sends the paid start, unless it was cancelled by the time it is its turn; the start time names the run. */
  start(op: 'analysis.start' | 'agents.start', args?: unknown): Promise<number>
  /** Tells the PC once, naming the run; `left` then rejects, unless the PC did not stop it: its end tells. */
  cancel(op: 'analysis.cancel' | 'agents.cancel'): Promise<void>
  /** The end of the run is known: a cancel is not sent any more (a 1.1 PC would end the next run with it). */
  ended(): void
  /** The cancel did not reach the PC: the background check (AnalysisWorker.java) goes on asking for the end. */
  lost(): boolean
  /** Rejects once this phone is no longer paired with the PC (one that is only offline stays the one of the run), or has canceled. */
  left: Promise<never>
}

/** One run on the PC paired now. `me`: this phone's id at that PC. */
export async function onPairedPc<T>(
  call: (op: string, args: unknown, timeoutMs: number | undefined, only: string | null, before?: () => void) => Promise<unknown>,
  status: Pick<typeof usePcStatus, 'getState' | 'subscribe'>,
  cancelled: () => boolean,
  me: () => Promise<string | undefined>,
  run: (pc: PcRun) => Promise<T>
): Promise<T> {
  const { pcId } = status.getState()
  const here = () => status.getState().pcId === pcId
  let sent = false
  let running = false
  let lost = false
  // The run ended for the phone: a start still waiting in line is not sent any more, also when this PC is paired again.
  let over = false
  let starting: Promise<unknown> = Promise.resolve()
  let end = () => {}
  let stop!: (e: Error) => void
  const left = new Promise<never>((_, fail) => {
    stop = fail
    end = status.subscribe(() => {
      if (here()) return
      over = true
      fail(running ? onThePc(t('Nicht mehr mit diesem PC gekoppelt. Die Analyse läuft dort weiter, das Ergebnis liegt am PC.'))
        : sent ? onThePc(t('Nicht mehr mit diesem PC gekoppelt. Die Analyse läuft dort vielleicht weiter.'))
          : new Error('not-paired'))
    })
  })
  // Nobody may be waiting for it at that moment.
  left.catch(() => {})
  try {
    return await run({
      call: (op, args, timeoutMs) => call(op, args, timeoutMs, pcId),
      start: async (op, args) => {
        starting = call(op, args, 15_000, pcId, () => {
          if (cancelled()) throw new Error(t('Abgebrochen'))
          if (over || !here()) throw new Error('not-paired')
          sent = true
        })
        const { started } = (await Promise.race([starting, left]).catch((e: Error) => {
          throw sent && e.message === 'offline' ? onThePc(t(PC_LOST)) : e
        })) as { started: number }
        running = true
        return started
      },
      cancel: async (op) => {
        if (!sent) return
        const took = await starting.then((r) => (r as { started: number }).started, (e: Error) => (e.message === 'offline' ? 'lost' : 'refused'))
        if (took === 'refused') return
        let started = took
        if (took === 'lost') {
          // The run may be under way all the same: it is the one this phone has there.
          const j = (await call(op === 'agents.cancel' ? 'agents.job' : 'analysis.job', undefined, undefined, pcId)) as { running: { started: number; by: string } | null }
          if (!j.running || j.running.by !== (await me())) return
          started = j.running.started
        }
        try {
          const stopped = await call(op, started, undefined, pcId, () => {
            if (over && took !== 'lost') throw new Error('over')
          })
          if (stopped === true && !over) stop(new Error(t('Abgebrochen')))
        } catch {
          // Its result may be loading by now.
          if (over) return
          lost = true
          stop(onThePc(t(PC_LOST)))
        }
      },
      ended: () => void (over = true),
      lost: () => lost,
      left
    })
  } finally {
    over = true
    end()
  }
}

/** What the PC's model will look at, and no more: up to 30 backtests on 10,000 bars would not fit the request. */
export function trimSeries(series: number[][]): number[][] {
  return series.map((s) => s.slice(-CONTEXT).map((v) => Number(v.toPrecision(7))))
}

/** Starts the model download on the PC and waits for it; `onPct` gets the percents, a failed download throws. */
export async function waitForModel(call: Call, onPct: (pct: number) => void, sleep = sleepMs): Promise<void> {
  await call('model.load')
  for (;;) {
    const s = (await call('model.state')) as ModelState
    if (s.pct !== null) onPct(s.pct)
    if (s.ready) return
    if (s.error) throw new Error(s.error)
    await sleep(1500)
  }
}

// The PC forgot the run (restarted while it ran) when it answers this often with neither it running nor its end.
const GONE_AFTER = 3

// As long as the background check (AnalysisWorker.java): no run takes that long.
const MAX_WAIT_MS = 3 * 60 * 60 * 1000

/**
 * Follows a run started on the PC until it ends; `onJob` gets its progress. Lost connections are waited out:
 * the run goes on on the PC regardless. 3 hours and `left` (onPairedPc) end the wait.
 * `local`: its model runs on the PC itself and costs nothing.
 */
export async function waitForRun<J extends { started: number } = AgentsJob, E extends { started: number; error?: string } = AgentsEnd>(
  call: Call,
  started: number,
  onJob: (j: J) => void,
  sleep = sleepMs,
  now: () => number = Date.now,
  op: 'agents.job' | 'analysis.job' = 'agents.job',
  left: Promise<never> = new Promise(() => {}),
  local = false
): Promise<E> {
  const broken = () => new Error([t('Die Analyse am PC wurde unterbrochen'), ...(local ? [] : [t('Eine fehlgeschlagene Anfrage kann beim Anbieter trotzdem Geld kosten.')])].join('\n'))
  let gone = 0
  const until = now() + MAX_WAIT_MS
  for (;;) {
    if (now() > until) throw broken()
    // Asks for this run's end, so a later run on the PC does not hide it. Offline for a moment: null, ask again.
    const j = (await Promise.race([call(op, started).catch(() => null), left])) as { running: J | null; last: E | null } | null
    if (j) {
      if (j.last?.started === started) return j.last
      if (j.running?.started === started) onJob(j.running)
      if (!j.running && ++gone >= GONE_AFTER) throw broken()
      if (j.running) gone = 0
    }
    await Promise.race([sleep(3000), left])
  }
}
