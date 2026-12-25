// The own analysis in the main process: wires runAnalysis to the real sources, the stored keys and the data
// folder, and offers it to the window.
import { app, BrowserWindow, ipcMain, net } from 'electron'
import { readFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { dailyCandles, sourcesOf, sourceWatch } from '../data/analysisData'
import { binanceDaily } from '../data/binance'
import { askAgain, bodyText, type Http } from '../data/http'
import { symbolEvents } from '../data/events/symbolEvents'
import { companyFor } from '../data/sec/company'
import { secInsider } from '../data/sec/insider'
import { secReasons, secRisks } from '../data/sec/filing'
import { candidatePool } from '../data/sec/peers'
import { homeIsins } from '../data/isin'
import type { SecOpts } from '../data/sec/client'
import { splitFactorOf, stockCandles, stockSourceNow, yahooDescription } from '../data/stocks'
import { ecbFx } from '../data/ecb'
import { ratesFor, tenYearFor } from '../data/rates'
import type { RateOpts } from '../data/rateBase'
import { daysBack as daysBackOf } from '../shared/analysis/asof'
import { peerPreview } from './peerRun'
import { bookSummary, horizonsOf, type BookEntry, type BookKind, type BookView } from '../shared/analysis/book'
import { coverageOf, type MethodId } from '../shared/analysis/coverage'
import { noSourceIds } from '../shared/analysis/phoneRules'
import { WATCH_MAX } from '../shared/analysis/watchlist'
import { getLang, t } from '../shared/i18n'
import { SYMBOL_RE } from '../shared/types'
import { agentsBusy, readKeys, setOtherRun } from './agents'
import { providerById, runsLocally } from '../shared/agents'
import { createJobs } from './analysisJob'
import { checkRunRequest, checkSaved, FOLDER_ID_RE, METHODS, runAnalysis, settleDue, SOURCE_ID_RE, withCost, type NewAnalysis, type RunRequest, type Step, type Used } from './analysisRun'
import { atMostEvery, oneAtATime } from './atMostEvery'
import { writeFileAtomic } from './atomicFile'
import { finnhubKey } from './keys'
import { isGone } from './link'
import { createBook, lessonTriesFile, type PcBook } from './decisionsFile'
import { fileCache } from './secCache'
import { archive } from './archive'
import { hasRun, listRuns, phoneRuns, readRun, removeRun, runDir, runsOf, saveRunIfNew, watchDir } from './analysisFiles'
import { dropPhone, importBatch, takenFrom } from './phoneImport'
import { createPurges } from './purges'
import { forecast, modelReady } from './forecast'
import { chat, chatTools, contextLength, waitForPause } from './llm'
import { createToolModels, PROBE, PROBE_TOOL, probeMessages } from './toolModels'

/** Root of the saved runs; backup.ts reads it too. */
export const analysisRoot = (): string => join(app.getPath('userData'), 'analysis')
const folder = (symbol: string): string => runDir(analysisRoot(), { symbols: [symbol] })

// AI models through Chromium's network stack: Node's fetch gives up after 300 s without a first byte (tested), a long
// answer in one piece needs more; llm.ts sets the wait (local 30 min, cloud 10 min) as the signal.
/** A model's answer is well below 1 MB; one without end would fill the memory. */
const MAX_ANSWER_BYTES = 8 * 1024 * 1024
const longWait: Http = async (url, init) => {
  // Every cloud provider is https, a local server hardly ever.
  const cloud = url.startsWith('https:')
  let res: Response
  try {
    res = await net.fetch(url, {
      method: init.method ?? 'GET',
      body: init.body,
      headers: init.headers,
      // Unlike Node's fetch, Chromium would keep the provider's cookies and send the key along to wherever it redirects.
      credentials: 'omit',
      redirect: cloud ? 'error' : 'follow',
      signal: AbortSignal.timeout(init.timeoutMs)
    })
  } catch (e) {
    // Chromium names failures by code (net::ERR_CONNECTION_REFUSED); say what it means.
    const msg = (e as Error).message ?? ''
    // `cause`: whether the request ever left (http.ts neverSent).
    const failed = (text: string) => new Error(text, { cause: msg })
    if (cloud && /ERR_CONNECTION_REFUSED/.test(msg)) throw failed(t('Keine Antwort vom Server'))
    if (cloud && /ERR_INTERNET_DISCONNECTED|ERR_ADDRESS_UNREACHABLE|ERR_NAME_NOT_RESOLVED/.test(msg)) throw failed(t('Keine Internetverbindung'))
    if (/ERR_CONNECTION_REFUSED|ERR_ADDRESS_UNREACHABLE|ERR_NAME_NOT_RESOLVED/.test(msg)) throw failed(t('Keine Verbindung zum lokalen Server – läuft er?'))
    if ((e as Error).name === 'TimeoutError' || /ERR_TIMED_OUT/.test(msg)) throw failed(t('Keine Antwort vom Server'))
    throw failed(msg)
  }
  return { status: res.status, ok: res.ok, json: async () => JSON.parse(await bodyText(res, MAX_ANSWER_BYTES)), text: () => bodyText(res, MAX_ANSWER_BYTES), setCookies: [] }
}

// Where the daily candles come from.
const load = { stock: (s: string) => stockCandles(s, '1D', finnhubKey(), false), binance: binanceDaily }

// The SEC answers, cached apart from the saved runs: never in a backup or the phone sync (backup.ts reads analysisRoot only).
// shortcut: SEC answers are never deleted (about 0.7 MB per compared firm), add an age sweep when the folder grows past a few hundred MB.
const secOpts = (): SecOpts => ({ cache: fileCache(join(app.getPath('userData'), 'sec')), now: () => Date.now(), version: app.getVersion() })
// The same folder as the SEC answers: rate keys start with treasury- or ecb- and never meet an SEC key.
const rateOpts = (): RateOpts => ({ cache: fileCache(join(app.getPath('userData'), 'sec')), now: () => Date.now(), version: app.getVersion() })

const books = new Map<BookKind, PcBook>()

/** The decision book of one kind in the app data folder; created on first use. */
export const book = (kind: BookKind): PcBook => {
  let b = books.get(kind)
  if (!b) books.set(kind, (b = createBook(join(app.getPath('userData'), 'decisions', kind))))
  return b
}

let toolModels: ReturnType<typeof createToolModels> | undefined
// Created on first use; the probe reads the keys when it runs, so a key changed since the first run counts.
const tools = () =>
  (toolModels ??= createToolModels(join(analysisRoot(), 'tool-models.json'), (provider, model, serverUrl) =>
    chatTools({ provider, model, serverUrl, messages: probeMessages, maxTokens: PROBE.maxTokens, tools: [PROBE_TOOL], timeoutMs: PROBE.timeoutMs }, readKeys()[provider] ?? null, longWait)
  ))

// One job for the window and a paired phone: "already running" holds for both.
const jobs = createJobs()
export const jobView = jobs.view
export const analysisRunning = (): boolean => jobs.view().running !== null
export const cancelRun = jobs.cancel

const refuseIfBusy = (): void => {
  if (analysisRunning() || agentsBusy()) throw new Error(t('Es läuft bereits eine Analyse'))
}

/** Also without a key: the request would still carry the data to the provider before it refuses. */
const refuseStart = (req: RunRequest): void => {
  refuseIfBusy()
  const p = providerById(req.provider)
  if (p.keyEnv && !readKeys()[p.id]) throw new Error(t('Für {provider} ist noch kein API-Key hinterlegt.', { provider: t(p.label) }))
}

/** Starts a run for a phone: checks the request and the busy state first, then the run goes on alone. */
export function startRun(reqArg: unknown, by: string): { started: number } {
  const req = checkRunRequest(reqArg)
  refuseStart(req)
  // The error is recorded in the job's end; nobody is left waiting for it.
  void run(req, () => {}, by).catch(() => {})
  return { started: jobs.view().running!.started }
}

// Finished runs whose file could not be written (disk full, folder locked), with the reason. They are paid for: listed with
// the saved ones, and each list tries again. shortcut: gone when the app quits, as the note on the report says.
const unsaved = new Map<string, { a: NewAnalysis; error: string }>()

/** Writes a finished run; the run as it is to be shown. */
async function keepRun(a: NewAnalysis): Promise<NewAnalysis> {
  const dir = runDir(analysisRoot(), a)
  try {
    await mkdir(dir, { recursive: true })
    await writeFileAtomic(join(dir, `${a.id}.json`), JSON.stringify(a))
    unsaved.delete(a.id)
    return a
  } catch (e) {
    const error = (e as NodeJS.ErrnoException).code ?? (e as Error).message
    unsaved.set(a.id, { a, error })
    return { ...a, report: `> ${t('Dieser Bericht ist noch nicht gespeichert ({error}). KandleOS versucht es beim nächsten Öffnen erneut. Beendest du die App vorher, ist er weg.', { error })}\n\n${a.report}` }
  }
}

/** The runs of one folder as listRuns, with those not saved yet. */
async function runsIn(dir: string, maxBytes?: number, keep?: unknown): Promise<NewAnalysis[]> {
  const waiting: NewAnalysis[] = []
  for (const { a } of [...unsaved.values()]) {
    const shown = await keepRun(a)
    if (unsaved.has(a.id) && runDir(analysisRoot(), a) === dir) waiting.push(shown)
  }
  const runs = await listRuns(dir, 20, maxBytes, Array.isArray(keep) ? keep : [])
  return waiting.length ? [...waiting.filter((a) => !runs.some((x) => x.id === a.id)), ...runs].sort((x, y) => (x.id < y.id ? 1 : -1)) : runs
}

async function run(reqArg: unknown, onStep: (s: Step) => void, by: string): Promise<NewAnalysis> {
  const req = checkRunRequest(reqArg)
  refuseStart(req)
  const started = jobs.begin(req, by)
  const used: Used = { in: 0, out: 0 }
  try {
    const keys = readKeys()
    const watch = sourceWatch({ ...load, stock: (s) => askAgain(() => load.stock(s)) })
    const a = await runAnalysis(req, {
      daily: (symbol, asOf) => dailyCandles(symbol, asOf, watch.load),
      events: (symbol) => symbolEvents(symbol, finnhubKey()),
      rates: (asOf, currency) => ratesFor(asOf, currency, { ...rateOpts(), fredKey: keys.fred || '' }),
      chat: (r) => chat(r, keys[r.provider] ?? null, longWait),
      chatTools: (r) => chatTools(r, keys[r.provider] ?? null, longWait),
      waitForModel: (r) => waitForPause(r, jobs.cancelled),
      canUseTools: (provider, model, serverUrl) => tools().can(provider, model, serverUrl),
      now: () => Date.now(),
      lang: getLang,
      onStep: (s) => {
        jobs.step(s)
        onStep(s)
      },
      cancelled: jobs.cancelled,
      appVersion: app.getVersion(),
      modelReady,
      forecast: (s, g) => forecast(s, g, () => {}),
      // Only read: an analysis never writes into the forecast archive.
      record: (k) => archive().summary(k).then((r) => r[k] ?? null),
      saved,
      book: (kind) => watch.book(book(kind)),
      lessonTries: lessonTriesFile(join(app.getPath('userData'), 'lesson-tries.json')),
      company: (symbol) => companyFor(symbol, secOpts(), homeIsins),
      insider: (symbol, asOf) => secInsider(symbol, asOf, secOpts(), homeIsins),
      risks: (symbol, asOf) => secRisks(symbol, asOf, secOpts(), homeIsins),
      reasons: (symbol, accn, asOf) => secReasons(symbol, accn, asOf, secOpts(), homeIsins),
      description: yahooDescription,
      tenYear: (asOf, currency) => tenYearFor(asOf, currency, rateOpts()),
      fx: (from, to, day) => ecbFx(from, to, day, app.getVersion()),
      splitFactor: splitFactorOf,
      candidates: (sic, year, revenue) => candidatePool(sic, year, revenue, secOpts()),
      contextLength
    }, used)
    const shown = await keepRun(a)
    jobs.end(started, { a })
    return shown
  } catch (e) {
    // Here, as only the text of an error reaches the window or a phone. A local model costs nothing.
    const err = runsLocally(req.provider, req.model) ? (e as Error) : withCost(e as Error, used)
    jobs.end(started, { error: err.message })
    throw err
  }
}

/** One saved run for a thesis review; null when the name or the file is not one this stage wrote. */
async function saved(symbol: string, id: string): Promise<NewAnalysis | null> {
  if (!SYMBOL_RE.test(symbol) || !SOURCE_ID_RE.test(id)) return null
  try {
    return checkSaved(JSON.parse(await readFile(join(folder(symbol), `${id}.json`), 'utf8')))
  } catch {
    return null
  }
}

/** Saved runs of a symbol (the first of a comparison), newest first; damaged files are left out. `maxBytes`, `keep`: as listRuns. */
export async function list(symbol: unknown, maxBytes?: number, keep?: unknown): Promise<NewAnalysis[]> {
  return typeof symbol === 'string' && SYMBOL_RE.test(symbol) ? runsIn(folder(symbol), maxBytes, keep) : []
}

/** Saved runs of one watchlist folder, newest first. */
export async function listFolder(id: unknown, maxBytes?: number, keep?: unknown): Promise<NewAnalysis[]> {
  return typeof id === 'string' && FOLDER_ID_RE.test(id) ? runsIn(watchDir(analysisRoot(), id), maxBytes, keep) : []
}

export async function coverage(method: unknown, symbols: unknown, asOf?: unknown) {
  const ok = METHODS.includes(method as MethodId) && Array.isArray(symbols) && symbols.length >= 1 && symbols.length <= (method === 'watchlist' ? WATCH_MAX : 5)
  if (!ok || !(symbols as unknown[]).every((s) => typeof s === 'string' && SYMBOL_RE.test(s))) return []
  const now = Math.floor(Date.now() / 1000)
  const daysBack = Number.isInteger(asOf) && (asOf as number) <= now ? daysBackOf(asOf as number, now) : undefined
  // Only whether keys exist goes to the window, never the keys.
  return coverageOf(method as MethodId, symbols as string[], { ...stockSourceNow(), hasFinnhub: !!finnhubKey(), hasModel: await modelReady(), daysBack })
}

/** The list the automatic run would compare, without prices (the picker before the start). */
export async function peers(symbol: unknown, asOf?: unknown) {
  const now = Math.floor(Date.now() / 1000)
  return peerPreview(symbol, Number.isInteger(asOf) && (asOf as number) <= now ? (asOf as number) : null, {
    company: (s) => companyFor(s, secOpts(), homeIsins),
    daily: (s, at) => dailyCandles(s, at, load),
    fx: (from, to, day) => ecbFx(from, to, day, app.getVersion()),
    splitFactor: splitFactorOf,
    candidates: (sic, year, revenue) => candidatePool(sic, year, revenue, secOpts()),
    cancelled: () => false,
    now: () => Date.now()
  })
}

const isKind = (kind: unknown): kind is BookKind => kind === 'live' || kind === 'replay' || kind === 'test'

/** The book of one kind as it is on disk (settling is its own call). */
export async function bookView(kind: unknown): Promise<BookView> {
  if (!isKind(kind)) return { rows: [], entries: [], settled: [], dropped: [], lessons: {} }
  const data = await book(kind).read()
  const closed = new Set([...data.settled, ...data.dropped].map((r) => `${r.id}#${r.h}`))
  const hasFinnhub = !!finnhubKey()
  const byId = new Map(data.entries.map((e) => [e.id, e]))
  const open = (id: string) => horizonsOf(byId.get(id)!).some((h) => !closed.has(`${id}#${h}`))
  return { ...data, rows: bookSummary(data.entries, data.settled), noSource: noSourceIds(data.entries, open, (s) => sourcesOf(s, hasFinnhub)) }
}

/** Where the runs and book lines of a phone or a backup go (checked in phoneImport.ts); made for one import. */
export const importIo = () => {
  // From the disk, so once and not for every result.
  const hasFinnhub = !!finnhubKey()
  return {
    saveRun: (a: NewAnalysis) => saveRunIfNew(analysisRoot(), a),
    hasRun: (a: NewAnalysis) => hasRun(analysisRoot(), a),
    // A rating (the only method that writes an entry) is never a folder run, so it lies under its symbol.
    runOf: (symbol: string, id: string) => readRun(analysisRoot(), { symbols: [symbol] }, id),
    phoneRuns: (device?: string) => phoneRuns(analysisRoot(), device),
    forgetPurges: () => purges().clear(),
    isGone,
    hasSource: (e: BookEntry) => !noSourceIds([e], () => true, (s) => sourcesOf(s, hasFinnhub)).length,
    book
  }
}

// The windows load their lists again; many small transfers must not keep them and this process busy.
const tellWindows = atMostEvery(2000, () => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('analysis:changed')
})

/** Takes the runs and book lines of the phone `device` while it is `paired`. */
export const importFromPhone = (batch: unknown, device: string, paired: () => boolean) =>
  importBatch(batch, { ...importIo(), device, ownStart: () => jobs.view().running?.started ?? null }, Date.now(), paired, tellWindows)

let purgeList: ReturnType<typeof createPurges> | null = null
/** The removed phones whose analyses are still to be deleted (index.ts). */
export const purges = () => (purgeList ??= createPurges(join(app.getPath('userData'), 'link-purge.json')))

const dropIo = { runsOf: (device: string) => runsOf(analysisRoot(), device), removeRun, book }
/** How much came from this phone. */
export const takenFromPhone = (device: string) => takenFrom(device, dropIo)
/** Deletes them for good, if that is still `wanted` when it begins. */
export const dropFromPhone = (device: string, wanted: () => Promise<boolean>): Promise<void> => dropPhone(device, dropIo, wanted).finally(tellWindows)

const resultsIn = (kind: BookKind): Promise<number> => book(kind).read().then((b) => b.settled.length + b.dropped.length)
const settling = (kind: BookKind) =>
  oneAtATime(async () => {
    const watch = sourceWatch(load)
    const b = watch.book(book(kind))
    const before = await resultsIn(kind)
    const nowSec = Math.floor(Date.now() / 1000)
    await settleDue(b, await b.due(), (s) => dailyCandles(s, nowSec, watch.load), nowSec, undefined, importIo().hasSource)
    // A phone may have asked, right after its transfer: an open book shows the results too.
    if ((await resultsIn(kind)) !== before) tellWindows()
  })
const settlings = { live: settling('live'), replay: settling('replay'), test: settling('test') }

/** Settles the due entries of one kind (a failure leaves them for the next time), then returns the book. */
export async function settleView(kind: unknown): Promise<BookView> {
  // A failure: shown as it is.
  if (isKind(kind)) await settlings[kind]().catch(() => {})
  return bookView(kind)
}

/** `device`: the phone that asked for it. */
export async function giveUp(kind: unknown, id: unknown, device?: string): Promise<boolean> {
  return isKind(kind) && typeof id === 'string' && SOURCE_ID_RE.test(id) ? book(kind).giveUp(id, Date.now() / 1000, device) : false
}

export function registerAnalysisIpc(): void {
  setOtherRun(analysisRunning)
  ipcMain.handle('analysis:available', () => true)
  ipcMain.handle('analysis:coverage', (_e, method, symbols, asOf) => coverage(method, symbols, asOf))
  ipcMain.handle('analysis:peers', (_e, symbol, asOf) => peers(symbol, asOf))
  ipcMain.handle('analysis:run', (e, req) => {
    const send = (s: Step | null) => !e.sender.isDestroyed() && e.sender.send('analysis:step', s)
    // null: the run is over, however it ended (the window may have been rebuilt since it started).
    return run(req, send, 'pc').finally(() => send(null))
  })
  ipcMain.handle('analysis:cancel', () => void cancelRun())
  ipcMain.handle('analysis:list', (_e, symbol, keep) => list(symbol, undefined, keep))
  ipcMain.handle('analysis:listFolder', (_e, id, keep) => listFolder(id, undefined, keep))
  ipcMain.handle('analysis:book', (_e, kind) => bookView(kind))
  ipcMain.handle('analysis:settle', (_e, kind) => settleView(kind))
  ipcMain.handle('analysis:giveUp', (_e, kind, id) => giveUp(kind, id))
}
