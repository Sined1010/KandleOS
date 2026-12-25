// Window side of the forecast archive: hands shown forecasts to main and settles finished ones with the same
// candle loaders the chart uses (Binance here, stocks through main).
import { afterSplit, givenUp, roundSig, settleBefore, settleEntry, type ArchiveEntry } from '../../../shared/archive'
import type { CandleProvider, Timeframe } from '../../../shared/types'
import type { ForecastResult } from '../components/ForecastInfo'
import { useStore } from '../store/useStore'
import { loadCandles } from './marketData'

export interface ArchiveContext {
  symbol: string
  timeframe: Timeframe
  provider: CandleProvider | undefined
  extended: boolean
  timeZone: string | undefined
  /** Made by the automatic refresh. */
  auto: boolean
}

/** Keeps a shown forecast in the archive, if archiving is on; main drops duplicates. */
export function archiveForecast(r: ForecastResult, ctx: ArchiveContext): void {
  if (!useStore.getState().forecastRun.archive || !ctx.provider) return
  const now = Date.now() / 1000
  const entry: ArchiveEntry = {
    id: `${Math.floor(now).toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    provider: ctx.provider,
    extended: ctx.extended,
    // Crypto has no exchange zone; Binance's daily bars start at midnight UTC.
    timeZone: ctx.timeZone ?? 'UTC',
    createdAt: Math.floor(now),
    baseTime: r.baseTime,
    base: roundSig(r.base),
    times: r.times,
    steps: r.raw.map((q) => q.map((v) => roundSig(v))),
    factor: r.bandScale,
    auto: ctx.auto,
    appVersion: __APP_VERSION__
  }
  void window.api.archive.add(entry).catch(() => {})
}

let settling = false

/**
 * Settles the archived forecasts whose last bar has closed, one after the other with a short pause, so the
 * sources are never flooded. A run already going ends a second call instead of waiting for it.
 */
export async function settleDue(symbol?: string): Promise<void> {
  if (settling) return
  settling = true
  try {
    const due = await window.api.archive.due(symbol)
    // What failed in this run, per source: a value it no longer has must not hold up the others.
    const failed: Partial<Record<CandleProvider, Set<string>>> = {}
    for (const e of due) {
      const bad = (failed[e.provider] ??= new Set())
      const asked = `${e.symbol} ${e.timeframe}`
      // shortcut: three dead values at the head of the list hold up their source until they are 30 days old; remember them across runs if that shows.
      if (bad.size >= 3 || bad.has(asked)) continue
      // The section just before this time ends with the last target bar.
      const before = settleBefore(e, Date.now() / 1000)
      let candles
      try {
        candles = (await loadCandles(e.symbol, e.timeframe, useStore.getState().finnhubKey, e.extended, { before, provider: e.provider })).candles
      } catch {
        // A source gone for good (its key removed, say) must not keep a forecast open forever.
        if (givenUp(e, Date.now() / 1000)) {
          await window.api.archive.settle(e.id, 'unsettleable')
          continue
        }
        // Three failures: offline, or the source refuses. It is left alone for the rest of this run; next time tries again.
        bad.add(asked)
        await new Promise((ok) => setTimeout(ok, 500))
        continue
      }
      // shortcut: a section that does not reach back to the first target bar counts as beyond the source's
      // history limit (Yahoo 1m keeps about a week); revisit if some source returns shorter sections.
      let result = !candles.length || candles[0].time > e.times[0] ? 'unsettleable' : settleEntry(e, candles, Date.now() / 1000)
      if (typeof result === 'object') {
        const factor = await window.api.archive.split(e.id).catch(() => null)
        // Unknown splits would score a good forecast as a huge miss for good: ask again next time.
        if (factor === null) result = givenUp(e, Date.now() / 1000) ? 'unsettleable' : 'pending'
        else if (factor !== 1) result = settleEntry(afterSplit(e, factor), candles, Date.now() / 1000)
      }
      if (result !== 'pending') await window.api.archive.settle(e.id, result)
      await new Promise((ok) => setTimeout(ok, 500))
    }
  } catch {
    // The archive could not be read; nothing to settle this time.
  } finally {
    settling = false
  }
}
