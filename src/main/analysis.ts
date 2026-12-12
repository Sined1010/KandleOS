// The own analysis in the main process: wires runAnalysis to the real sources, the stored keys and the data
// folder, and offers it to the window. Development builds only until stage 2 ships (design 2026-12-10): index.ts
// registers these handlers only when the app is not packaged, so a release has no way in.
import { app, ipcMain, net } from 'electron'
import { readdir, readFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { dailyCandles, riskFree } from '../data/analysisData'
import { binanceDaily } from '../data/binance'
import type { Http } from '../data/http'
import { symbolEvents } from '../data/events/symbolEvents'
import { stockCandles, stockSourceNow } from '../data/stocks'
import { bookSummary, type BookKind, type BookView } from '../shared/analysis/book'
import { coverageOf, type MethodId } from '../shared/analysis/coverage'
import { WATCH_MAX } from '../shared/analysis/watchlist'
import { getLang, t } from '../shared/i18n'
import { SYMBOL_RE, symbolFolder } from '../shared/types'
import { agentsBusy, readKeys, setOtherRun } from './agents'
import { checkSaved, FOLDER_ID_RE, METHODS, runAnalysis, settleDue, SOURCE_ID_RE, type NewAnalysis, type Step } from './analysisRun'
import { writeFileAtomic } from './atomicFile'
import { finnhubKey } from './keys'
import { createBook, type Book } from './decisionsFile'
import { archive } from './archive'
import { forecast, modelReady } from './forecast'
import { chat, chatTools, waitForPause } from './llm'
import { createToolModels, PROBE, PROBE_TOOL, probeMessages } from './toolModels'

const folder = (symbol: string): string => join(app.getPath('userData'), 'analysis', symbolFolder(symbol))
// The "_" prefix cannot come from symbolFolder (SYMBOL_RE starts with a letter, digit or ^), so a folder never meets a symbol.
const watchFolder = (id: string): string => join(app.getPath('userData'), 'analysis', `_folder-${id}`)

// Local models through Chromium's network stack: Node's fetch gives up after 300 s without a first byte (tested), a
// slow local model answering 16 000 tokens in one piece needs longer; llm.ts sets the wait (15 min) as the signal.
const longWait: Http = async (url, init) => {
  let res: Response
  try {
    res = await net.fetch(url, { method: init.method ?? 'GET', body: init.body, headers: init.headers, signal: AbortSignal.timeout(init.timeoutMs) })
  } catch (e) {
    // Chromium names failures by code (net::ERR_CONNECTION_REFUSED); say what it means.
    const msg = (e as Error).message ?? ''
    if (/ERR_CONNECTION_REFUSED|ERR_ADDRESS_UNREACHABLE|ERR_NAME_NOT_RESOLVED/.test(msg)) throw new Error(t('Keine Verbindung zum lokalen Server – läuft er?'))
    if ((e as Error).name === 'TimeoutError' || /ERR_TIMED_OUT/.test(msg)) throw new Error(t('Keine Antwort vom Server'))
    throw e
  }
  return { status: res.status, ok: res.ok, json: () => res.json(), text: () => res.text(), setCookies: [] }
}

// Where the daily candles come from.
const load = { stock: (s: string) => stockCandles(s, '1D', finnhubKey(), false), binance: binanceDaily }

const books = new Map<BookKind, Book>()

/** The decision book of one kind in the app data folder; created on first use. */
export const book = (kind: BookKind): Book => {
  let b = books.get(kind)
  if (!b) books.set(kind, (b = createBook(join(app.getPath('userData'), 'decisions', kind))))
  return b
}

let toolModels: ReturnType<typeof createToolModels> | undefined
// Created on first use; the probe reads the keys when it runs, so a key changed since the first run counts.
const tools = () =>
  (toolModels ??= createToolModels(join(app.getPath('userData'), 'analysis', 'tool-models.json'), (provider, model, serverUrl) =>
    chatTools({ provider, model, serverUrl, messages: probeMessages, maxTokens: PROBE.maxTokens, tools: [PROBE_TOOL], timeoutMs: PROBE.timeoutMs }, readKeys()[provider] ?? null, longWait)
  ))

let running = false
export const analysisRunning = (): boolean => running
let cancel = false

async function run(req: unknown, onStep: (s: Step) => void): Promise<NewAnalysis> {
  if (running || agentsBusy()) throw new Error(t('Es läuft bereits eine Analyse'))
  running = true
  cancel = false
  try {
    const keys = readKeys()
    const a = await runAnalysis(req, {
      daily: (symbol, asOf) => dailyCandles(symbol, asOf, load),
      events: (symbol) => symbolEvents(symbol, finnhubKey()),
      riskFree: (asOf) => riskFree(keys.fred ?? '', asOf),
      chat: (r) => chat(r, keys[r.provider] ?? null, longWait),
      chatTools: (r) => chatTools(r, keys[r.provider] ?? null, longWait),
      waitForModel: (r) => waitForPause(r, () => cancel),
      canUseTools: (provider, model, serverUrl) => tools().can(provider, model, serverUrl),
      now: () => Date.now(),
      lang: getLang,
      onStep,
      cancelled: () => cancel,
      appVersion: app.getVersion(),
      modelReady,
      forecast: (s, g) => forecast(s, g, () => {}),
      // Only read: an analysis never writes into the forecast archive.
      record: (k) => archive().summary(k).then((r) => r[k] ?? null),
      saved,
      book
    })
    const dir = a.folderId ? watchFolder(a.folderId) : folder(a.symbols[0])
    await mkdir(dir, { recursive: true })
    await writeFileAtomic(join(dir, `${a.id}.json`), JSON.stringify(a))
    return a
  } finally {
    running = false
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

/** Saved runs of a symbol (the first of a comparison), newest first; damaged files are left out. */
async function list(symbol: unknown): Promise<NewAnalysis[]> {
  return typeof symbol === 'string' && SYMBOL_RE.test(symbol) ? listDir(folder(symbol)) : []
}

/** Saved runs of one watchlist folder, newest first. */
async function listFolder(id: unknown): Promise<NewAnalysis[]> {
  return typeof id === 'string' && FOLDER_ID_RE.test(id) ? listDir(watchFolder(id)) : []
}

async function listDir(dir: string): Promise<NewAnalysis[]> {
  try {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 20)
    // Only well-formed files: anything else in the folder would break the panel.
    const read = (f: string) => readFile(join(dir, f), 'utf8').then((s) => checkSaved(JSON.parse(s))).catch(() => null)
    return (await Promise.all(files.map(read))).filter((a): a is NewAnalysis => a !== null)
  } catch {
    return []
  }
}

async function coverage(method: unknown, symbols: unknown) {
  const ok = METHODS.includes(method as MethodId) && Array.isArray(symbols) && symbols.length >= 1 && symbols.length <= (method === 'watchlist' ? WATCH_MAX : 5)
  if (!ok || !(symbols as unknown[]).every((s) => typeof s === 'string' && SYMBOL_RE.test(s))) return []
  const keys = readKeys()
  // Only whether keys exist goes to the window, never the keys.
  return coverageOf(method as MethodId, symbols as string[], { ...stockSourceNow(), hasFinnhub: !!finnhubKey(), hasFred: !!keys.fred, hasModel: await modelReady() })
}

const isKind = (kind: unknown): kind is BookKind => kind === 'live' || kind === 'replay' || kind === 'test'

/** The book of one kind as it is on disk (settling is its own call). */
async function bookView(kind: unknown): Promise<BookView> {
  if (!isKind(kind)) return { rows: [], entries: [], settled: [], dropped: [], lessons: {} }
  const data = await book(kind).read()
  return { ...data, rows: bookSummary(data.entries, data.settled) }
}

/** Settles the due entries of one kind (a failure leaves them for the next time), then returns the book. */
async function settleView(kind: unknown): Promise<BookView> {
  if (isKind(kind)) {
    const b = book(kind)
    try {
      const nowSec = Math.floor(Date.now() / 1000)
      await settleDue(b, await b.due(), (s) => dailyCandles(s, nowSec, load), nowSec)
    } catch {
      // Shown as it is.
    }
  }
  return bookView(kind)
}

async function giveUp(kind: unknown, id: unknown): Promise<boolean> {
  return isKind(kind) && typeof id === 'string' && SOURCE_ID_RE.test(id) ? book(kind).giveUp(id) : false
}

export function registerAnalysisIpc(): void {
  setOtherRun(() => running)
  ipcMain.handle('analysis:available', () => true)
  ipcMain.handle('analysis:coverage', (_e, method, symbols) => coverage(method, symbols))
  ipcMain.handle('analysis:run', (e, req) => {
    const send = (s: Step | null) => !e.sender.isDestroyed() && e.sender.send('analysis:step', s)
    // null: the run is over, however it ended (the window may have been rebuilt since it started).
    return run(req, send).finally(() => send(null))
  })
  ipcMain.handle('analysis:cancel', () => void (cancel = true))
  ipcMain.handle('analysis:list', (_e, symbol) => list(symbol))
  ipcMain.handle('analysis:listFolder', (_e, id) => listFolder(id))
  ipcMain.handle('analysis:book', (_e, kind) => bookView(kind))
  ipcMain.handle('analysis:settle', (_e, kind) => settleView(kind))
  ipcMain.handle('analysis:giveUp', (_e, kind, id) => giveUp(kind, id))
}
