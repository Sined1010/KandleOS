import { app, utilityProcess, type UtilityProcess } from 'electron'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { t } from '../shared/i18n'
import { groupBatches } from '../shared/forecast'
import { FORECAST_MIN_BARS } from '../shared/types'
import { renameRetry } from './atomicFile'
import type { ForecastAnswer, ForecastJob } from './forecastWorker'

// Chronos-2 (amazon/chronos-2, Apache-2.0) as fp32 ONNX export by sktime: 2048 bars in, 64 steps x 21 quantiles out.
const MODEL = {
  // A fixed revision, not `main`: a new export there would fail the checksum below for every new install.
  url: 'https://huggingface.co/sktime/chronos2-onnx/resolve/84282421a54142dc689c0a71bc9876285b60bdae/chronos2-ctx2048-h64.onnx',
  bytes: 481_610_807,
  sha256: 'f06aba77b0445061b78639008074d71f45af8c0edf16c9dbe4c9ea513c422c0e'
}
const CONTEXT = 2048
// The quantile levels behind each step's 21 values are listed in shared/forecast.ts (QUANTILES).
const LEVELS = 21
// Up to 30 backtests plus the live close and wick series, with room; the model runs them 16 at a time.
const MAX_SERIES = 64

const modelFile = (): string => join(app.getPath('userData'), 'models', 'chronos2-ctx2048-h64.onnx')

async function download(onProgress: (share: number) => void): Promise<void> {
  await mkdir(dirname(modelFile()), { recursive: true })
  const part = modelFile() + '.part'
  const res = await fetch(MODEL.url)
  if (!res.ok || !res.body) throw new Error(t('Modell-Download fehlgeschlagen (HTTP {status})', { status: res.status }))
  const hash = createHash('sha256')
  let done = 0
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk)
      done += chunk.length
      onProgress(done / MODEL.bytes)
      cb(null, chunk)
    }
  })
  try {
    await pipeline(Readable.fromWeb(res.body as never), meter, createWriteStream(part))
    // A truncated or tampered file must never be loaded.
    if (hash.digest('hex') !== MODEL.sha256) throw new Error(t('Modell-Download beschädigt (Prüfsumme falsch)'))
    await renameRetry(part, modelFile())
  } catch (e) {
    await rm(part, { force: true })
    throw e
  }
}

/** The model file is there in full, so a forecast needs no download first. */
export const modelReady = (): Promise<boolean> => stat(modelFile()).then((s) => s.size === MODEL.bytes, () => false)

let fetching: Promise<void> | null = null
// Everyone waiting for the model hears the download, not only whoever started it (the window or a phone).
const listeners = new Set<(share: number) => void>()

function ensureModel(onProgress: (share: number) => void): Promise<void> {
  listeners.add(onProgress)
  fetching ??= (async () => {
    if (!(await modelReady())) await download((share) => listeners.forEach((l) => l(share)))
  })().finally(() => (fetching = null))
  return fetching.finally(() => listeners.delete(onProgress))
}

// The child that holds the model (forecastWorker.ts), started with the first forecast; it ends with the app.
let child: UtilityProcess | null = null
let lastId = 0
const waiting = new Map<number, { resolve: (q: Float32Array[]) => void; reject: (e: Error) => void }>()

function startChild(): UtilityProcess {
  const p = utilityProcess.fork(join(__dirname, 'forecastWorker.js'), [], { serviceName: 'KandleOS forecast' })
  p.on('message', (a: ForecastAnswer) => {
    const w = waiting.get(a.id)
    waiting.delete(a.id)
    if ('error' in a) w?.reject(new Error(a.error))
    else w?.resolve(a.quantiles)
  })
  // A fatal error is followed by 'exit'; without a listener it would be thrown here in main.
  p.on('error', () => {})
  p.on('exit', () => {
    child = null
    for (const w of waiting.values()) w.reject(new Error(t('Die Prognose wurde unerwartet beendet. Bitte noch einmal versuchen.')))
    waiting.clear()
  })
  return p
}

/** Runs the model calls in the child; none only loads the model there. */
function compute(calls: ForecastJob['calls']): Promise<Float32Array[]> {
  const to = (child ??= startChild())
  const job: ForecastJob = { id: ++lastId, file: modelFile(), calls }
  return new Promise((resolve, reject) => {
    waiting.set(job.id, { resolve, reject })
    to.postMessage(job)
  })
}

/** Downloads (if needed) and loads the model, for the window's AI panel and a paired phone (which then asks for the progress). */
export const loadModel = (onProgress: (share: number) => void): Promise<unknown> => ensureModel(onProgress).then(() => compute([]))

/**
 * Forecasts the next 64 bars of each price series (up to the last 2048 values each).
 * Returns per series and step the 21 quantile values. Series with the same group id are forecast together
 * (Chronos-2 lets them inform each other, e.g. close, high and low of one chart); without groups every
 * series stands alone.
 */
export async function forecast(
  seriesArg: unknown,
  groupsArg: unknown,
  onProgress: (share: number) => void
): Promise<number[][][]> {
  if (!Array.isArray(seriesArg) || !seriesArg.length || seriesArg.length > MAX_SERIES)
    throw new Error(t('Ungültige Prognose-Anfrage'))
  const groups =
    groupsArg === undefined || groupsArg === null ? seriesArg.map((_, i) => i) : (groupsArg as unknown[])
  const validGroups =
    Array.isArray(groups) &&
    groups.length === seriesArg.length &&
    groups.every((g) => Number.isInteger(g) && (g as number) >= 0)
  if (!validGroups) throw new Error(t('Ungültige Prognose-Gruppen'))
  for (const closes of seriesArg)
    if (!Array.isArray(closes) || closes.length < FORECAST_MIN_BARS || !closes.every((v) => Number.isFinite(v)))
      throw new Error(t('Zu wenige Kursdaten für eine Prognose (mindestens {min} Kerzen)', { min: FORECAST_MIN_BARS }))
  let batches: number[][]
  try {
    batches = groupBatches(groups as number[])
  } catch {
    throw new Error(t('Ungültige Prognose-Gruppen'))
  }
  const all = (seriesArg as number[][]).map((c) => c.slice(-CONTEXT))
  await ensureModel(onProgress)
  const results = await compute(
    batches.map((idx) => {
      // Group ids only need to match within one call.
      const ids = new Map<number, number>()
      const local = idx.map((i) => {
        const g = (groups as number[])[i]
        if (!ids.has(g)) ids.set(g, ids.size)
        return ids.get(g)!
      })
      // Shorter histories are left-padded with NaN, which the model treats as missing.
      const context = new Float32Array(idx.length * CONTEXT).fill(NaN)
      idx.forEach((i, b) => context.set(all[i], (b + 1) * CONTEXT - all[i].length))
      return { context, groups: local }
    })
  )
  const out: number[][][] = new Array(all.length)
  batches.forEach((idx, k) => {
    const q = results[k]
    const steps = q.length / idx.length / LEVELS
    // The model can output slightly crossing quantiles; sorted once here, bands, median and backtests all see a valid order.
    idx.forEach((orig, b) => {
      out[orig] = Array.from({ length: steps }, (_, i) =>
        Array.from(q.subarray((b * steps + i) * LEVELS, (b * steps + i + 1) * LEVELS)).sort((x, y) => x - y)
      )
    })
  })
  return out
}
