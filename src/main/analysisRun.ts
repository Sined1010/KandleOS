// One run of the own analysis (stage 1a): data up to the cut-off → fact sheet → the model writes → figures checked.
// Everything it needs from outside comes in as RunDeps, so it runs in tests without network or Electron
// (analysis.ts wires the real sources). The window or a phone sends the request: it is checked here.
import { eventsAsOf } from '../data/analysisData.ts'
import { MODEL_RE, PROVIDERS, SERVER_URL_RE, type ProviderId } from '../shared/agents.ts'
import { asOfDay, isGap, type Daily, type Gap } from '../shared/analysis/asof.ts'
import { benchmarkFor, type MethodId } from '../shared/analysis/coverage.ts'
import { sourceList, type FactSheet } from '../shared/analysis/facts.ts'
import { compareSheet, riskSheet, technicalSheet } from '../shared/analysis/methods.ts'
import { ALLOWED, checkNumbers } from '../shared/analysis/numberCheck.ts'
import { writeMessages } from '../shared/analysis/prompts.ts'
import type { EventsResult } from '../shared/events.ts'
import { t } from '../shared/i18n.ts'
import { isCrypto, SYMBOL_RE } from '../shared/types.ts'
import type { ChatRequest, ChatResult } from './llm.ts'

export type Step = 'data' | 'compute' | 'write' | 'check'

/** The cut-off is always now in stage 1a; replay (a past cut-off) comes with stage 1d. */
export interface RunRequest {
  method: MethodId
  symbols: string[]
  provider: ProviderId
  model: string
  serverUrl?: string
}

export interface RunDeps {
  daily(symbol: string, asOf: number): Promise<Daily | Gap>
  events(symbol: string): Promise<EventsResult>
  riskFree(asOf: number): Promise<{ pct: number; date: string } | Gap>
  chat(req: ChatRequest): Promise<ChatResult>
  /** Milliseconds. */
  now(): number
  lang(): 'de' | 'en'
  onStep(s: Step): void
  cancelled(): boolean
  appVersion: string
}

export interface NewAnalysis {
  format: 1
  id: string
  method: MethodId
  symbols: string[]
  /** Unix seconds. */
  asOf: number
  createdAt: number
  durationSec: number
  provider: ProviderId
  model: string
  sheet: FactSheet
  report: string
  check: { untagged: number; mismatched: number }
  stop: ChatResult['stop']
  tokens: { in: number; out: number }
  appVersion: string
}

const METHODS: MethodId[] = ['technical', 'risk', 'compare']
const NO_EVENTS: EventsResult = { deals: [], filings: [], news: [], notes: [], fetchedAt: 0 }

export function checkRunRequest(v: unknown): RunRequest {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const symbols = Array.isArray(r.symbols) ? r.symbols : []
  const count = r.method === 'compare' ? symbols.length >= 2 && symbols.length <= 5 : symbols.length === 1
  const ok =
    METHODS.includes(r.method as MethodId) &&
    count &&
    symbols.every((s) => typeof s === 'string' && SYMBOL_RE.test(s)) &&
    new Set(symbols).size === symbols.length &&
    PROVIDERS.some((p) => p.id === r.provider) &&
    typeof r.model === 'string' &&
    MODEL_RE.test(r.model) &&
    (r.serverUrl === undefined || (typeof r.serverUrl === 'string' && SERVER_URL_RE.test(r.serverUrl)))
  if (!ok) throw new Error(t('Ungültige Anfrage für die Analyse'))
  return {
    method: r.method as MethodId,
    symbols: symbols as string[],
    provider: r.provider as ProviderId,
    model: r.model as string,
    ...(r.serverUrl !== undefined && { serverUrl: r.serverUrl as string })
  }
}

export async function runAnalysis(reqArg: unknown, deps: RunDeps): Promise<NewAnalysis> {
  const req = checkRunRequest(reqArg)
  const createdAt = deps.now()
  const asOf = Math.floor(createdAt / 1000)
  const lang = deps.lang()
  // shortcut: a cancel takes effect between steps only; http() has no abort signal, add one if local runs hang too long.
  const step = (s: Step) => {
    if (deps.cancelled()) throw new Error(t('Analyse abgebrochen'))
    deps.onStep(s)
  }

  step('data')
  // Technical analysis compares with nothing.
  const benchSymbol = req.method === 'technical' ? null : benchmarkFor(req.symbols[0])
  const [values, bench] = await Promise.all([
    Promise.all(req.symbols.map((s) => deps.daily(s, asOf))),
    benchSymbol ? deps.daily(benchSymbol, asOf) : Promise.resolve<Gap>({ what: t('Vergleichsindex'), reason: t('Kein Vergleichsindex für diesen Markt') })
  ])
  const first = values[0]
  const risk =
    req.method === 'risk' && !isGap(first)
      ? // Coins have no insiders or filings: their events (exchange flows) are not used.
        await Promise.all([isCrypto(first.symbol) ? NO_EVENTS : deps.events(first.symbol).catch(() => null), deps.riskFree(asOf)])
      : null

  step('compute')
  let sheet: FactSheet
  if (req.method === 'compare') sheet = compareSheet(values, bench, asOf, lang)
  else if (isGap(first)) throw new Error(`${first.what}: ${first.reason}`)
  else if (req.method === 'technical') sheet = technicalSheet(first, asOf, lang)
  else {
    const [events, rate] = risk!
    const ev = events
      ? eventsAsOf(events, asOf, asOf, first.timeZone)
      : { deals: [], filings: [], news: [], gaps: [{ what: t('Events'), reason: t('Quelle hat nicht geantwortet') }], missing: ['insider', 'filings', 'news'] }
    sheet = riskSheet(first, bench, rate, ev, asOf, lang)
  }
  if (!sheet.facts.length) throw new Error(sheet.gaps.map((g) => `${g.what}: ${g.reason}`).join('; '))

  step('write')
  const answer = await deps.chat({ provider: req.provider, model: req.model, messages: writeMessages(sheet), maxTokens: 16000, serverUrl: req.serverUrl })

  step('check')
  const checked = checkNumbers(answer.text, sheet.facts, lang, ALLOWED[req.method], sheet.notes)
  const notes = [
    ...(answer.stop === 'length' ? [t('Bericht abgeschnitten (Längengrenze des Modells)')] : []),
    ...(checked.untagged || checked.mismatched
      ? [t('Markiert: {u} Zahlen ohne Kennung [?], {m} Zahlen, die nicht zum Faktenblatt passen [n≠].', { u: checked.untagged, m: checked.mismatched })]
      : [])
  ]
  const report = [checked.text, ...notes.map((n) => `> ${n}`), sourceList(sheet)].join('\n\n')
  return {
    format: 1,
    id: `${asOfDay(asOf)}_${createdAt}`,
    method: req.method,
    symbols: req.symbols,
    asOf,
    createdAt,
    durationSec: Math.round((deps.now() - createdAt) / 1000),
    provider: req.provider,
    model: req.model,
    sheet,
    report,
    check: { untagged: checked.untagged, mismatched: checked.mismatched },
    stop: answer.stop,
    tokens: { in: answer.tokensIn, out: answer.tokensOut },
    appVersion: deps.appVersion
  }
}
