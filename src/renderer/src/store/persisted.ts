// The store fields written to the file. Anything else (replay, undo history, open dialogs, actions) lives only in memory.
import { CLOUD, type CloudProvider } from '../../../mobile/aiRoute.ts'
import { MODEL_RE } from '../../../shared/agents.ts'
import { VERSION_RE } from '../../../shared/version.ts'
import type { ForecastRun } from './useStore.ts'

export const PERSISTED = [
  'updateCheck', 'updateLatest', 'updateCheckedAt', 'stockSource', 'yahooExtra', 'language', 'agentsConfig', 'range',
  'extendedHours', 'aiMode', 'forecastView', 'forecastRun', 'disclaimerAccepted', 'tabHintSeen', 'eventFilters', 'flowBars', 'flowSupply',
  'eventsOn', 'eventsSeen', 'alarmsSeen', 'replayHoldAi', 'replayHoldPatterns', 'names', 'symbol', 'timeframe', 'tabs',
  'activeTab', 'folders', 'pinned', 'watchlistView', 'watchlistSort', 'indicators', 'drawings', 'charts', 'alarms',
  'instantAlarms', 'alarmSound', 'magnet', 'toolbarWide', 'toolbarAuto', 'toolLast', 'posCompact', 'posAccount', 'posCurrency', 'posRiskPct',
  'posFee', 'posSpread', 'posFractional', 'fxRates', 'fxManual', 'sync', 'phoneAi'
] as const

/** Only the saved fields of a read file: a backup carrying memory-only state (a replay, an undo history) cannot plant it. */
export function persistedOnly(p: unknown): Record<string, unknown> {
  const src = (p ?? {}) as Record<string, unknown>
  return Object.fromEntries(PERSISTED.filter((k) => Object.hasOwn(src, k)).map((k) => [k, src[k]]))
}

/** Forecast settings from a file, field by field over `base`: any other number would hang the window or fill its memory. */
export function checkForecastRun(base: ForecastRun, v: unknown): ForecastRun {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const bool = (k: 'calibrate' | 'autoUpdate' | 'archive') => (typeof o[k] === 'boolean' ? (o[k] as boolean) : base[k])
  return {
    horizon: (['auto', 8, 16, 32] as const).find((x) => x === o.horizon) ?? base.horizon,
    backtestRuns: ([0, 10, 30] as const).find((x) => x === o.backtestRuns) ?? base.backtestRuns,
    calibrate: bool('calibrate'),
    autoUpdate: bool('autoUpdate'),
    archive: bool('archive')
  }
}

/** When the update check last ran and what it found: a time ahead of the clock would switch the check off without a sign. */
export const checkUpdateMemory = (at: unknown, latest: unknown, now = Date.now()): { updateCheckedAt: number; updateLatest: string | null } => ({
  updateCheckedAt: typeof at === 'number' && at > 0 && at <= now ? at : 0,
  updateLatest: typeof latest === 'string' && VERSION_RE.test(latest) ? latest : null
})

/** The phone's own AI choice from a file: a cloud provider and a model the run accepts, else none (the default then). */
export function checkPhoneAi(v: unknown): { provider: CloudProvider; model: string } | null {
  const o = v as { provider?: unknown; model?: unknown } | null
  if (!o || typeof o !== 'object' || !CLOUD.includes(o.provider as CloudProvider) || typeof o.model !== 'string' || !MODEL_RE.test(o.model)) return null
  return { provider: o.provider as CloudProvider, model: o.model }
}
