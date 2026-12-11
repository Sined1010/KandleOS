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
import { coverageOf, type MethodId } from '../shared/analysis/coverage'
import { getLang, t } from '../shared/i18n'
import { SYMBOL_RE, symbolFolder } from '../shared/types'
import { agentsBusy, readKeys, setOtherRun } from './agents'
import { runAnalysis, type NewAnalysis, type Step } from './analysisRun'
import { writeFileAtomic } from './atomicFile'
import { finnhubKey } from './keys'
import { chat } from './llm'

const folder = (symbol: string): string => join(app.getPath('userData'), 'analysis', symbolFolder(symbol))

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

let running = false
let cancel = false

async function run(req: unknown, onStep: (s: Step) => void): Promise<NewAnalysis> {
  if (running || agentsBusy()) throw new Error(t('Es läuft bereits eine Analyse'))
  running = true
  cancel = false
  try {
    const keys = readKeys()
    const load = { stock: (s: string) => stockCandles(s, '1D', finnhubKey(), false), binance: binanceDaily }
    const a = await runAnalysis(req, {
      daily: (symbol, asOf) => dailyCandles(symbol, asOf, load),
      events: (symbol) => symbolEvents(symbol, finnhubKey()),
      riskFree: (asOf) => riskFree(keys.fred ?? '', asOf),
      chat: (r) => chat(r, keys[r.provider] ?? null, longWait),
      now: () => Date.now(),
      lang: getLang,
      onStep,
      cancelled: () => cancel,
      appVersion: app.getVersion()
    })
    await mkdir(folder(a.symbols[0]), { recursive: true })
    await writeFileAtomic(join(folder(a.symbols[0]), `${a.id}.json`), JSON.stringify(a))
    return a
  } finally {
    running = false
  }
}

/** Saved runs of a symbol (the first of a comparison), newest first; damaged files are left out. */
async function list(symbol: unknown): Promise<NewAnalysis[]> {
  if (typeof symbol !== 'string' || !SYMBOL_RE.test(symbol)) return []
  try {
    const dir = folder(symbol)
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 20)
    const read = (f: string) => readFile(join(dir, f), 'utf8').then(JSON.parse).catch(() => null)
    // Only files this stage wrote: anything else in the folder would break the panel.
    return (await Promise.all(files.map(read))).filter((a) => a?.format === 1 && typeof a.report === 'string' && a.check && a.sheet)
  } catch {
    return []
  }
}

function coverage(method: unknown, symbols: unknown) {
  const ok = ['technical', 'risk', 'compare'].includes(method as string) && Array.isArray(symbols) && symbols.length >= 1 && symbols.length <= 5
  if (!ok || !(symbols as unknown[]).every((s) => typeof s === 'string' && SYMBOL_RE.test(s))) return []
  const keys = readKeys()
  // Only whether keys exist goes to the window, never the keys.
  return coverageOf(method as MethodId, symbols as string[], { ...stockSourceNow(), hasFinnhub: !!finnhubKey(), hasFred: !!keys.fred })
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
}
