// What a paired phone may ask the PC to compute (Android Abschnitt 3), without Electron: the forecast model, the
// forecast archive and TradingAgents. A fixed list; everything else (setup, LLM keys, clearing the archive) is
// refused. The callees check their inputs as they do for the window's IPC.
import { homedir } from 'node:os'
import type { importBatch } from './phoneImport.ts'
import { isinValid } from '../data/isin.ts'
import { localContextOf, modelsFor, runsLocally, serverUrlFor, serverUrlOf, type ProviderId } from '../shared/agents.ts'
import { withoutDevice } from '../shared/analysis/book.ts'
import { t } from '../shared/i18n.ts'
import { fallsDue } from '../shared/archive.ts'
import { isObj, TF_SECONDS, type Timeframe } from '../shared/types.ts'

/** How long an answer of BaFin counts for the phones. */
const BAFIN_AGE_MS = 10 * 60_000

/** The part of the window's AgentsConfig (renderer store) a phone's run is built from. */
interface PcAgentsConfig {
  provider?: ProviderId
  models?: Partial<Record<ProviderId, { deep: string; quick: string }>>
  analysts?: unknown
  debateRounds?: unknown
  ollamaUrl?: string
  lmstudioUrl?: string
  followUp?: boolean
  localContext?: unknown
}

export interface RemoteDeps {
  forecast(series: unknown, groups: unknown): Promise<number[][][]>
  modelReady(): Promise<boolean>
  loadModel(onProgress: (share: number) => void): Promise<unknown>
  archive: { add(entry: unknown, device: string): Promise<boolean>; summary(key?: string): Promise<Record<string, unknown>> }
  agents: {
    status(): unknown
    /** Names of the stored keys only, never their values. */
    keys(): Record<string, boolean>
    /** The PC window's analysis settings (provider, models, analysts), or null. */
    config(): unknown
    /** Starts a run without waiting for it; rejects at once when it cannot start. */
    start(req: unknown, device: string): Promise<{ started: number }>
    /** With `started`, `last` is the end of that run (or null). */
    job(started?: number): unknown
    /** Stops the run that began then, no other; false when it does not. */
    cancel(started: number): boolean
    results(symbol: unknown): Promise<unknown[]>
  }
  /** The own AI analysis. */
  analysis: {
    /** The PC window's forecast setting "calibrate". */
    calibrate(): boolean
    start(req: unknown, device: string): { started: number }
    job(started?: number): unknown
    cancel(started: number): boolean
    coverage(method: unknown, symbols: unknown): Promise<unknown>
    peers(symbol: unknown): Promise<unknown>
    list(symbol: unknown): Promise<unknown>
    listFolder(id: unknown): Promise<unknown>
    book(kind: unknown): Promise<unknown>
    settle(kind: unknown): Promise<unknown>
    giveUp(kind: unknown, id: unknown, device: string): Promise<unknown>
    /** A phone's own runs and book lines, checked by the callee. */
    importFromPhone(batch: unknown, device: string): ReturnType<typeof importBatch>
  }
  /** Told after a phone started a run that costs money: the PC's user sees it at once. */
  paidRun(device: string, symbols: unknown[]): void
  /** BaFin's insider dealings of a German ISIN, fetched for a phone whose own request BaFin's headers break. */
  bafin(isin: string): Promise<unknown>
}

export interface ModelState {
  ready: boolean
  /** Download progress in whole percent while it runs (100 once done), null when none ran or it failed. */
  pct: number | null
  error: string
}

// Where a path begins: "C:\", "file:", "/x", "~/x", "../x", "\\server". Not inside a web address or "1/2".
const PATH = /file:|\b[A-Za-z]:[\\/]|(?<![\w:/.<~])[.~]*[\\/](?=\S)/i

/**
 * An error for the phone without file paths: they name the user. A line ends where the first one begins, as a path may hold
 * spaces and nobody can tell where it ends; what a failed run cost stands on a line of its own.
 */
const withoutPaths = (text: string): string => text.split('\n').map(lineWithoutPaths).join('\n')
function lineWithoutPaths(text: string): string {
  const home = homedir()
  const at = [text.search(PATH), home.length > 3 ? text.toLowerCase().indexOf(home.toLowerCase()) : -1].filter((i) => i >= 0)
  return at.length ? `${text.slice(0, Math.min(...at)).replace(/[\s'"`(]+$/, '')} …`.trim() : text
}

type Job = { running?: { started?: number; by?: string } | null; last?: { by?: string; error?: string } | null } | null
/** The same for how a run ended: that error is part of an answer. Another phone that started a run stays without its id. */
function jobFor(job: unknown, device: string): unknown {
  const j = job as Job
  const by = <T extends { by?: string }>(x: T): T => (x.by === undefined || x.by === 'pc' || x.by === device ? x : { ...x, by: 'phone' })
  return j && { ...j, ...(j.running && { running: by(j.running) }), ...(j.last && { last: { ...by(j.last), ...(j.last.error && { error: withoutPaths(j.last.error) }) } }) }
}

/** "Abbrechen" on a phone: true when it stopped the run the phone names. A 1.1 phone names none and means what is running. */
const stop = (of: { job(): unknown; cancel(started: number): boolean }) => (named: unknown): boolean => {
  const started = named ?? (of.job() as Job)?.running?.started
  return typeof started === 'number' && of.cancel(started)
}

/** A phone removed: the run it started here must not go on costing money. */
export function stopRunsOf(device: string, ...jobs: { job(): unknown; cancel(started: number): unknown }[]): void {
  for (const of of jobs) {
    const run = (of.job() as Job)?.running
    if (run?.by === device && typeof run.started === 'number') of.cancel(run.started)
  }
}

/** Which phone a run, entry or result came from is the PC's own note. */
const noDevices = (v: unknown): unknown => (Array.isArray(v) ? v.map((x) => (isObj(x) ? withoutDevice(x) : x)) : v)
const bookWithout = (v: unknown): unknown => (isObj(v) ? { ...v, entries: noDevices(v.entries), settled: noDevices(v.settled), dropped: noDevices(v.dropped) } : v)

export function createRemoteOps(deps: RemoteDeps): (op: string, args: unknown, device: string) => Promise<unknown> {
  // The download takes minutes: the phone starts it and then asks for the progress.
  let loading = false
  let pct: number | null = null
  let error = ''
  // What a phone may ask only once at a time: a search or a transfer it gave up on goes on here.
  const busy = new Set<string>()
  const oneEach = (name: string, fn: (args: unknown, device: string) => Promise<unknown>) => async (args: unknown, device: string) => {
    const key = `${name}#${device}`
    if (busy.has(key)) throw new Error('busy')
    busy.add(key)
    try {
      return await fn(args, device)
    } finally {
      busy.delete(key)
    }
  }

  // Lists may be long: read one after the other for a phone. Not `busy` at once, which older ones show as an error; the phone
  // itself waits 15 s for an answer.
  const turns = (waitMs: number) => {
    const lines = new Map<string, Promise<unknown>>()
    return (fn: (args: unknown) => Promise<unknown>) => (args: unknown, device: string) => {
      const before = lines.get(device)
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<never>((_ok, fail) => before && (timer = setTimeout(() => fail(new Error('busy')), waitMs)))
      const run = before ? Promise.race([before, late]).finally(() => clearTimeout(timer)).then(() => fn(args)) : fn(args)
      const done = Promise.allSettled([before, run])
      lines.set(device, done)
      void done.then(() => lines.get(device) === done && lines.delete(device))
      return run
    }
  }
  const inTurn = turns(10_000)
  const deals = new Map<string, { at: number; res: unknown }>()

  const ops: Record<string, (args: unknown, device: string) => unknown> = {
    // The phone waits two minutes for one.
    forecast: turns(60_000)(async (args) => {
      // Without the model a forecast would start the 480 MB download inside one request.
      if (!(await deps.modelReady())) throw new Error('no-model')
      const a = args as { series?: unknown; groups?: unknown } | null
      return deps.forecast(a?.series, a?.groups)
    }),
    'model.ready': () => deps.modelReady(),
    'model.load': () => {
      if (loading) return null
      loading = true
      pct = 0
      error = ''
      deps
        .loadModel((share) => (pct = Math.floor(share * 100)))
        .then(
          () => (pct = 100),
          (e: Error) => {
            pct = null
            error = e.message || 'failed'
          }
        )
        .finally(() => (loading = false))
      return null
    },
    'model.state': async (): Promise<ModelState> => ({ ready: await deps.modelReady(), pct, error: withoutPaths(error) }),
    'archive.add': (entry, device) => {
      // Only one that falls due: it is settled or given up like the window's, and can be thinned.
      const e = entry as { timeframe?: unknown; baseTime?: unknown; times?: unknown } | null
      if (!TF_SECONDS[e?.timeframe as Timeframe] || typeof e?.baseTime !== 'number' || !Array.isArray(e.times) || typeof e.times.at(-1) !== 'number') return false
      return fallsDue(e as Parameters<typeof fallsDue>[0], Date.now() / 1000) && deps.archive.add(entry, device)
    },
    'archive.summary': (key) => deps.archive.summary(typeof key === 'string' ? key : undefined),
    'agents.status': () => deps.agents.status(),
    'agents.keys': () => deps.agents.keys(),
    'agents.config': () => {
      // The set provider's models spelled out: a phone of another version has other defaults, and analysis.start refuses a model that is not the PC's.
      const c = deps.agents.config() as PcAgentsConfig | null
      return c?.provider ? { ...c, models: { ...c.models, [c.provider]: modelsFor(c.provider, c.models?.[c.provider]) } } : c
    },
    'agents.start': async (req, device) => {
      // The phone picks only the value and its forecast. Provider, models (paid calls) and the local server address are
      // the PC's own settings, as the window would run them; runAgents checks the result as usual.
      const c = deps.agents.config() as PcAgentsConfig | null
      if (!c?.provider) throw new Error(t('Die umfassende Analyse ist noch nicht eingerichtet'))
      const r = req as { symbol?: unknown; chronos?: unknown; provider?: unknown; deepModel?: unknown; quickModel?: unknown } | null
      const models = modelsFor(c.provider, c.models?.[c.provider])
      // As analysis.start: what the phone showed as free must not become a paid run.
      const other = (shown: unknown, now: string) => shown !== undefined && shown !== now
      if (other(r?.provider, c.provider) || other(r?.deepModel, models.deep) || other(r?.quickModel, models.quick)) throw new Error(t('Am PC ist inzwischen eine andere KI eingestellt. Bitte prüfen und noch einmal starten.'))
      const started = await deps.agents.start(
        {
          symbol: r?.symbol,
          chronos: r?.chronos,
          provider: c.provider,
          deepModel: models.deep,
          quickModel: models.quick,
          analysts: c.analysts,
          debateRounds: c.debateRounds,
          ...serverUrlFor({ ...c, provider: c.provider })
        },
        device
      )
      if (!runsLocally(c.provider, models.deep) || !runsLocally(c.provider, models.quick)) deps.paidRun(device, [r?.symbol])
      return started
    },
    'agents.job': (started, device) => jobFor(deps.agents.job(Number.isFinite(started) ? (started as number) : undefined), device),
    'agents.cancel': stop(deps.agents),
    'agents.results': inTurn((symbol) => deps.agents.results(symbol)),
    'events.bafin': turns(10_000)(async (isin) => {
      if (typeof isin !== 'string' || !isin.startsWith('DE') || !isinValid(isin)) throw new Error('bad-isin')
      const known = deals.get(isin)
      if (known && Date.now() - known.at < BAFIN_AGE_MS) return known.res
      const res = await deps.bafin(isin)
      for (const [k, v] of deals) if (Date.now() - v.at >= BAFIN_AGE_MS) deals.delete(k)
      deals.set(isin, { at: Date.now(), res })
      return res
    })
  }

  const an = deps.analysis
  const o = (v: unknown) => (v ?? {}) as Record<string, unknown>
  Object.assign(ops, {
    'analysis.available': () => true,
    'analysis.coverage': (a: unknown) => an.coverage(o(a).method, o(a).symbols),
    'analysis.peers': oneEach('peers', (a) => an.peers(o(a).symbol)),
    'analysis.start': async (req: unknown, device: string) => {
      // Provider, model, server, follow-up and calibration are the PC's; replay dates never come from a phone. It may choose the test book; without that a run goes into the live one.
      const c = deps.agents.config() as PcAgentsConfig | null
      if (!c?.provider) throw new Error(t('KI-Analyse am PC noch nicht eingerichtet'))
      const r = o(req)
      const model = modelsFor(c.provider, c.models?.[c.provider]).deep
      // The phone names the AI it showed: with another one by now, this could be a paid run nobody agreed to.
      if (r.provider !== c.provider || r.model !== model) throw new Error(t('Am PC ist inzwischen eine andere KI eingestellt. Bitte prüfen und noch einmal starten.'))
      const started = await an.start(
        {
          method: r.method,
          symbols: r.symbols,
          sourceId: r.sourceId,
          folderId: r.folderId,
          ...(r.method === 'peers' && r.peers !== undefined && { peers: r.peers }),
          ...(r.book === 'test' && { book: 'test' }),
          provider: c.provider,
          model,
          ...serverUrlOf({ ...c, provider: c.provider }),
          ...(c.followUp === false && { followUp: false }),
          localContext: localContextOf(c),
          calibrate: an.calibrate()
        },
        device
      )
      if (!runsLocally(c.provider, model)) deps.paidRun(device, r.symbols as unknown[])
      return started
    },
    'analysis.job': (started: unknown, device: string) => jobFor(an.job(Number.isFinite(started) ? (started as number) : undefined), device),
    'analysis.cancel': stop(an),
    'analysis.list': inTurn(async (symbol) => noDevices(await an.list(symbol))),
    'analysis.listFolder': inTurn(async (id) => noDevices(await an.listFolder(id))),
    'analysis.book': async (kind: unknown) => bookWithout(await an.book(kind)),
    'analysis.settle': async (kind: unknown) => bookWithout(await an.settle(kind)),
    'analysis.giveUp': (a: unknown, device: string) => an.giveUp(o(a).kind, o(a).id, device),
    'analysis.import': oneEach('import', (batch, device) => an.importFromPhone(batch, device))
  })

  return async (op, args, device) => {
    const fn = Object.hasOwn(ops, op) ? ops[op] : undefined
    if (!fn) throw new Error('unknown-op')
    try {
      return (await fn(args, device)) ?? null
    } catch (e) {
      throw new Error(withoutPaths((e as Error).message))
    }
  }
}
