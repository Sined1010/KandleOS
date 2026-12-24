// The three follow-up tools a model may call after the first sheet: pure functions, no fetching (that is RunDeps' job).
// A model's arguments are untrusted: checkCall validates them, and the cut-off always comes from the run.
import type { ToolCall, ToolSpec } from '../../main/llm.ts'
import { correlate } from '../compute/correlation.ts'
import { riskOf } from '../compute/risk.ts'
import type { NewsItem } from '../events.ts'
import { t } from '../i18n.ts'
import { isCrypto, SYMBOL_RE } from '../types.ts'
import { asOfDay, type Daily } from './asof.ts'
import type { MethodId } from './coverage.ts'
import type { Risk } from '../sec/filingText.ts'
import { addFact, cleanNews, readingText, type FactSheet } from './facts.ts'
import { lastYear, WINDOWS, yearSeries } from './methods.ts'

export const FOLLOW_UP = {
  steps: 8,
  callsPerStep: 3,
  peers: 3,
  returns: 4,
  news: 10,
  sections: 3,
  sectionChars: 6000,
  tokens: 60_000,
  maxTokens: 8000,
  stepMs: { cloud: 120_000, local: 300_000 },
  totalMs: { cloud: 360_000, local: 900_000 }
} as const

const CUT = 'Data only up to the analysis cut-off.'
const sym = { type: 'string', description: 'Ticker symbol, e.g. MSFT' }
const day = (what: string) => ({ type: 'string', description: `${what}, YYYY-MM-DD` })
const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })

export const TOOLS: ToolSpec[] = [
  { name: 'peer', description: `Add a comparable company that is not part of the analysis: its returns, volatility and correlation with the analyzed value. ${CUT}`, parameters: schema({ symbol: sym }) },
  { name: 'news', description: `Fetch more recent headlines for a value of the analysis. ${CUT}`, parameters: schema({ symbol: sym }) },
  {
    name: 'return_between',
    description: `Price return of a value between two days (the last trading day on or before each date). ${CUT}`,
    parameters: schema({ symbol: sym, from: day('Start day'), to: day('End day, after the start and not after the cut-off') })
  }
]

export const SECTION_TOOL: ToolSpec = {
  name: 'filing_section',
  description: 'Read the full text of one risk of the newest annual report by its number in the excerpt (R1, R2 …).',
  parameters: schema({ number: { type: 'integer', minimum: 1, description: 'Number of the risk, e.g. 2 for R2' } })
}

export type Outcome = 'added' | 'none' | 'refused' | 'failed' | 'repeat' | 'limit'
export type CallLog = { name: string; args: string; outcome: Outcome; ids: number[]; reason?: string }

/** `bench`: the index whose facts are on the sheet already (rating and risk). */
type Ctx = { method: MethodId; symbols: string[]; peers: string[]; asOfDay: string; counts: Record<string, number>; bench?: string; /** How many risks the sheet lists. */ risks?: number }
type Checked = { ok: true; name: 'peer' | 'news' | 'return_between' | 'filing_section'; symbol: string; from?: string; to?: string; number?: number } | { ok: false; reason: string }

// Total: an impossible day (2026-13-01) is invalid input, never a RangeError from toISOString.
const isDay = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const ms = Date.parse(`${v}T00:00:00Z`)
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === v
}

export function checkCall(c: ToolCall, ctx: Ctx): Checked {
  const no = (reason: string): Checked => ({ ok: false, reason })
  const name = c.name
  if (name === 'filing_section') {
    if (ctx.method !== 'filing') return no(t('Unbekanntes Werkzeug'))
    const n = (c.args as { number?: unknown } | null)?.number
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > (ctx.risks ?? 0)) return no(t('Ungültige Angaben'))
    return (ctx.counts[name] ?? 0) >= FOLLOW_UP.sections ? no(t('Grenze für dieses Werkzeug erreicht')) : { ok: true, name, symbol: '', number: n }
  }
  if (name !== 'peer' && name !== 'news' && name !== 'return_between') return no(t('Unbekanntes Werkzeug'))
  const a = c.args
  if (!a || typeof a !== 'object' || typeof (a as { symbol?: unknown }).symbol !== 'string') return no(t('Ungültige Angaben'))
  const symbol = (a as { symbol: string }).symbol.toUpperCase()
  if (!SYMBOL_RE.test(symbol)) return no(t('Ungültige Angaben'))
  const full = (ctx.counts[name] ?? 0) >= (name === 'peer' ? FOLLOW_UP.peers : FOLLOW_UP.returns)
  if (name === 'peer') {
    // A value added later would sit outside the orders the code builds, and the model would rank it itself.
    if (ctx.method === 'compare') return no(t('Beim Wertvergleich nicht vorgesehen'))
    // The index as a peer would repeat its return and volatility under the same labels.
    if (ctx.symbols.includes(symbol) || symbol === ctx.bench) return no(t('Wert gehört schon zur Analyse'))
    return full ? no(t('Grenze für dieses Werkzeug erreicht')) : { ok: true, name, symbol }
  }
  if (name === 'news') {
    if (!ctx.symbols.includes(symbol)) return no(t('Nur für Werte dieser Analyse'))
    return isCrypto(symbol) ? no(t('Für Krypto gibt es keine Schlagzeilen')) : { ok: true, name, symbol }
  }
  if (!ctx.symbols.includes(symbol) && !ctx.peers.includes(symbol)) return no(t('Nur für Werte dieser Analyse'))
  const { from, to } = a as { from?: unknown; to?: unknown }
  if (!isDay(from) || !isDay(to) || from >= to) return no(t('Ungültige Angaben'))
  if (to > ctx.asOfDay) return no(t('Datum nach dem Stichtag'))
  return full ? no(t('Grenze für dieses Werkzeug erreicht')) : { ok: true, name, symbol, from, to }
}

export function fillPeer(s: FactSheet, base: Daily, peer: Daily): number[] {
  const [facts, notes, gaps] = [s.facts.length, s.notes.length, s.gaps.length]
  try {
    const series = yearSeries(peer)
    const r = riskOf(series)
    const corr = correlate([yearSeries(base), series], 'returns')
    if ('error' in r || 'error' in corr) throw new Error('no figures')
    const at = { source: peer.source, date: r.to }
    for (const [key, label] of WINDOWS)
      if (key !== '6 months') addFact(s, { label: t('{symbol}: Rendite {window}', { symbol: peer.symbol, window: label() }), value: r.windows.find((w) => w.window === key)?.return_pct, unit: 'pct', needsDirection: true, ...at })
    const since = { symbol: peer.symbol, date: r.from }
    const vol = addFact(s, { label: lastYear(peer).full ? t('{symbol}: Volatilität 1 Jahr', since) : t('{symbol}: Volatilität seit {date}', since), value: r.volatility_pct, unit: 'pct', ...at })
    const cor = addFact(s, { label: t('Korrelation der Tagesrenditen {a} / {b}', { a: base.symbol, b: peer.symbol }), value: corr.matrix[0][1], unit: 'ratio', source: peer.source, date: corr.to ?? r.to })
    // A peer too short for volatility or correlation would be half a comparison: take it back whole.
    if (!vol || !cor) throw new Error('no figures')
    return s.facts.slice(facts).map((f) => f.id)
  } catch {
    s.facts.length = facts
    s.notes.length = notes
    s.gaps.length = gaps
    return []
  }
}

export function fillReturn(s: FactSheet, d: Daily, from: string, to: string): number[] {
  const days = d.candles.map((c) => ({ day: asOfDay(c.time, d.timeZone), close: c.close }))
  const onOrBefore = (limit: string) => days.filter((x) => x.day <= limit).at(-1)
  const [a, b] = [onOrBefore(from), onOrBefore(to)]
  if (!a || !b || a.day === b.day) return []
  const f = addFact(s, { label: t('{symbol}: Rendite {from} bis {to}', { symbol: d.symbol, from: a.day, to: b.day }), value: (b.close / a.close - 1) * 100, unit: 'pct', needsDirection: true, source: d.source, date: b.day })
  return f ? [f.id] : []
}

/** At most 5 excerpts on a sheet: a sixth would replace nothing, so it is refused. */
export function fillSection(s: FactSheet, r: Risk, n: number, source: string, date: string): boolean {
  if ((s.reading?.length ?? 0) >= 5) return false
  ;(s.reading ??= []).push({ title: t('Risiko R{n} (Text)', { n }), text: readingText(`${r.head} ${r.body}`, FOLLOW_UP.sectionChars), source, date })
  return true
}

export function fillNews(s: FactSheet, news: NewsItem[], timeZone: string | undefined): number {
  // The note's tail (quotes included) comes from the same translation, so the check holds in both languages.
  const tail = (h: string) => {
    const full = t('Schlagzeile vom {date} ({source}): „{headline}“', { date: '', source: '', headline: h })
    return full.slice(full.indexOf('(): ') + 4) // the first one: a headline may hold its own "): "
  }
  const seen = new Set<string>()
  const fresh = news
    .map(cleanNews)
    .sort((x, y) => y.time - x.time)
    .filter((n) => {
      if (seen.has(n.headline)) return false
      seen.add(n.headline)
      return !s.notes.some((note) => note.endsWith(tail(n.headline)))
    })
    .slice(0, FOLLOW_UP.news)
  for (const n of fresh) s.notes.push(t('Schlagzeile vom {date} ({source}): „{headline}“', { date: asOfDay(n.time, timeZone), source: n.source, headline: n.headline }))
  return fresh.length
}

/** One line per call; the heading comes from followUpMessages. */
export function alreadyAsked(log: CallLog[]): string {
  // A news call adds notes, not facts: no ids to name.
  const added = (c: CallLog) => (c.ids.length ? `added ${c.ids.map((i) => `[${i}]`).join(', ')}` : 'added (headlines in notes)')
  const line = (c: CallLog) => `- ${c.name}(${c.args}): ${c.outcome === 'added' ? added(c) : c.outcome}${c.outcome !== 'added' && c.reason ? ` – ${c.reason}` : ''}`
  return log.map(line).join('\n')
}

/** Fixed reasons for what the fetching in the run can meet; never an error text from outside. */
export const FETCH_REASONS = {
  noPrices: () => t('Keine Kurse für diesen Wert'),
  noPricesInRange: () => t('Keine Kurse in diesem Zeitraum'),
  noMoreNews: () => t('Keine weiteren Schlagzeilen'),
  newsUnavailable: () => t('Schlagzeilen-Quelle nicht verfügbar'),
  failed: () => t('Abruf fehlgeschlagen')
}
