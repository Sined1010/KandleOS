// The store fields written to the file. Anything else (replay, undo history, open dialogs, actions) lives only in memory.
import { CLOUD, type CloudProvider } from '../../../mobile/aiRoute.ts'
import { MODEL_RE } from '../../../shared/agents.ts'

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

/** The phone's own AI choice from a file: a cloud provider and a model the run accepts, else none (the default then). */
export function checkPhoneAi(v: unknown): { provider: CloudProvider; model: string } | null {
  const o = v as { provider?: unknown; model?: unknown } | null
  if (!o || typeof o !== 'object' || !CLOUD.includes(o.provider as CloudProvider) || typeof o.model !== 'string' || !MODEL_RE.test(o.model)) return null
  return { provider: o.provider as CloudProvider, model: o.model }
}
