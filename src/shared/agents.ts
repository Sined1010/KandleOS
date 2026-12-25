// TradingAgents (multi-agent LLM analysis) as seen from KandleOS: the providers a user can choose, how a run's
// progress maps to stages, and how its final texts are read. The Python side is resources/agents/kandleos_agents.py.
import type { AgentsConfig } from '../renderer/src/store/useStore.ts'
import { msg, t } from './i18n.ts'
import { cryptoQuoteAsset, isCrypto, isObj } from './types.ts'

export type ProviderId = 'anthropic' | 'openai' | 'google' | 'deepseek' | 'qwen' | 'ollama' | 'lmstudio'

export interface Provider {
  id: ProviderId
  label: string
  /** Environment variable TradingAgents reads the key from; null for local models. */
  keyEnv: string | null
  /** Where to get a key. */
  keyUrl?: string
  /** Suggestions, the first is the default; any other ID can be typed in. `quick` follows TradingAgents 0.7.1 (model_catalog.py), `deep` also serves the own analysis and has newer models (providers' lists, 2026-12-23). Its defaults are picked by hand from the providers' strong models, not simply the dearest. */
  quick: string[]
  deep: string[]
}

export const PROVIDERS: Provider[] = [
  {
    id: 'anthropic',
    label: 'Claude (Anthropic)',
    keyEnv: 'ANTHROPIC_API_KEY',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    quick: ['claude-sonnet-5', 'claude-haiku-4-5'],
    deep: ['claude-opus-5-6', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-6', 'claude-fable-5-1', 'claude-sonnet-5-5', 'claude-sonnet-5']
  },
  {
    id: 'openai',
    label: 'OpenAI',
    keyEnv: 'OPENAI_API_KEY',
    keyUrl: 'https://platform.openai.com/api-keys',
    quick: ['gpt-6-luna', 'gpt-5.6-luna', 'gpt-5.6-terra'],
    deep: ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-sol', 'gpt-6.1-terra', 'gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.5']
  },
  {
    id: 'google',
    label: 'Google Gemini',
    keyEnv: 'GOOGLE_API_KEY',
    keyUrl: 'https://aistudio.google.com/apikey',
    quick: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
    deep: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.1-pro-preview', 'gemini-3.6-flash']
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    keyEnv: 'DEEPSEEK_API_KEY',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    quick: ['deepseek-flash'],
    deep: ['deepseek-v4-pro', 'deepseek-flash']
  },
  {
    id: 'qwen',
    label: 'Qwen (Alibaba)',
    keyEnv: 'DASHSCOPE_API_KEY',
    keyUrl: 'https://modelstudio.console.alibabacloud.com/',
    quick: ['qwen3.8-flash'],
    deep: ['qwen4-max', 'qwen3.8-max', 'qwen3.8-flash']
  },
  {
    id: 'ollama',
    label: msg('Ollama (lokal)'),
    keyEnv: null,
    quick: ['qwen3:latest', 'gpt-oss:latest', 'glm-4.7-flash:latest'],
    deep: ['glm-4.7-flash:latest', 'gpt-oss:latest', 'qwen3:latest']
  },
  {
    id: 'lmstudio',
    label: msg('LM Studio (lokal)'),
    keyEnv: null,
    // IDs as LM Studio lists them; the setup offers the ones actually downloaded.
    quick: ['qwen/qwen3-30b-a3b', 'openai/gpt-oss-20b', 'google/gemma-3-12b'],
    deep: ['qwen/qwen3-30b-a3b', 'openai/gpt-oss-20b', 'google/gemma-3-12b']
  }
]

/** The providers' own names for the suggested cloud models. */
const MODEL_NAMES: Record<string, string> = {
  'claude-opus-5-6': 'Claude Opus 5.6',
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-fable-5-2': 'Claude Fable 5.2',
  'claude-fable-5-1': 'Claude Fable 5.1',
  'claude-sonnet-5-6': 'Claude Sonnet 5.6',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-sonnet-5': 'Claude Sonnet 5',
  'gpt-6-sol': 'GPT-6 Sol',
  'gpt-6.3-astra': 'GPT-6.3 Astra',
  'gpt-6.2-sol': 'GPT-6.2 Sol',
  'gpt-6.1-terra': 'GPT-6.1 Terra',
  'gpt-6-astra': 'GPT-6 Astra',
  'gpt-5.6-sol': 'GPT-5.6 Sol',
  'gpt-5.5': 'GPT-5.5',
  'gemini-3.8-flash': 'Gemini 3.8 Flash',
  'gemini-4-carbon': 'Gemini Carbon',
  'gemini-4-neon': 'Gemini Neon',
  'gemini-helium': 'Gemini Helium',
  'gemini-4-hydrogen': 'Gemini Hydrogen',
  'gemini-3.1-pro-preview': 'Gemini 3.1 Pro (Preview)',
  'gemini-3.6-flash': 'Gemini 3.6 Flash',
  'deepseek-v4-pro': 'DeepSeek V4 Pro',
  'deepseek-flash': 'DeepSeek Flash',
  'qwen3.8-max': 'Qwen3.8 Max',
  'qwen4-max': 'Qwen4 Max',
  'qwen3.8-flash': 'Qwen3.8 Flash',
  // Data collection of TradingAgents (`quick`).
  'claude-haiku-4-5': 'Claude Haiku 4.5',
  'gpt-6-luna': 'GPT-6 Luna',
  'gpt-5.6-luna': 'GPT-5.6 Luna',
  'gpt-5.6-terra': 'GPT-5.6 Terra',
  'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite',
  'gemini-3.1-flash-lite': 'Gemini 3.1 Flash-Lite'
}
/** A model as people know it; a typed or local one keeps its ID. */
export const modelName = (id: string): string => (Object.hasOwn(MODEL_NAMES, id) ? MODEL_NAMES[id] : id)

/** Free and on this computer: Ollama passes models named "…-cloud" or "…:cloud" on to its own servers. */
export const runsLocally = (provider: ProviderId, model: string): boolean => provider === 'lmstudio' || (provider === 'ollama' && !/[:-]cloud$/i.test(model))

/** TradingAgents feeds its memory into later runs: what only local models have read must not reach a model elsewhere. */
export const memoryFolder = (provider: ProviderId, deep: string, quick: string): 'local' | 'cloud' =>
  runsLocally(provider, deep) && runsLocally(provider, quick) ? 'local' : 'cloud'

export const providerById = (id: ProviderId): Provider => PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0]

/** The provider's name beside a model: Ollama's cloud models are not "local". */
export const providerName = (id: ProviderId, model: string): string => (id === 'ollama' && !runsLocally(id, model) ? t('Ollama (Cloud)') : t(providerById(id).label))

/**
 * The PC's analysis settings as a phone takes them over (mobile/api.ts): only known fields of the right kind, so a
 * broken answer cannot break the phone's analysis panel. Missing fields keep the phone's own.
 */
export function checkAgentsConfig(v: unknown): Partial<AgentsConfig> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const c = v as Record<string, unknown>
  const out: Partial<AgentsConfig> = {}
  if (PROVIDERS.some((p) => p.id === c.provider)) out.provider = c.provider as ProviderId
  if (c.models && typeof c.models === 'object' && !Array.isArray(c.models)) {
    const models: AgentsConfig['models'] = {}
    for (const p of PROVIDERS) {
      const m = (c.models as Record<string, { deep?: unknown; quick?: unknown } | null>)[p.id]
      if (m && typeof m.deep === 'string' && typeof m.quick === 'string' && m.deep.length <= 80 && m.quick.length <= 80) models[p.id] = { deep: m.deep, quick: m.quick }
    }
    out.models = models
  }
  if (Array.isArray(c.analysts) && c.analysts.length && c.analysts.every((a) => ANALYSTS.some(([id]) => id === a))) out.analysts = c.analysts as AnalystId[]
  if (Number.isInteger(c.debateRounds) && (c.debateRounds as number) >= 1 && (c.debateRounds as number) <= 3) out.debateRounds = c.debateRounds as number
  if (typeof c.ollamaUrl === 'string' && c.ollamaUrl.length <= 200) out.ollamaUrl = c.ollamaUrl
  if (typeof c.lmstudioUrl === 'string' && c.lmstudioUrl.length <= 200) out.lmstudioUrl = c.lmstudioUrl
  if (typeof c.followUp === 'boolean') out.followUp = c.followUp
  if (isLocalContext(c.localContext)) out.localContext = c.localContext
  return out
}

/** The context length a local model is loaded with, as the user set it (when the server does not report it). */
export const LOCAL_CONTEXT = { min: 4000, max: 262144, standard: 16000 } as const
export const isLocalContext = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= LOCAL_CONTEXT.min && (v as number) <= LOCAL_CONTEXT.max
/** The setting, or the standard when it is missing or out of range. */
export const localContextOf = (c: { localContext?: unknown }): number => (isLocalContext(c.localContext) ? c.localContext : LOCAL_CONTEXT.standard)

/** Models in use for a provider: the user's choice, else the catalog's first suggestion. */
export function modelsFor(provider: ProviderId, chosen?: { deep: string; quick: string }) {
  const p = providerById(provider)
  return { deep: chosen?.deep || p.deep[0], quick: chosen?.quick || p.quick[0] }
}

/**
 * The longest answer asked of a model, thinking included. Only the suggested cloud models get the larger room: for all
 * of them the providers allow it, an older model typed in by hand might refuse the request.
 */
export const answerTokens = (provider: ProviderId, model: string): number => {
  const p = providerById(provider)
  return p.keyEnv && p.deep.includes(model) ? 32000 : 16000
}

/** Where LM Studio's and Ollama's local servers listen unless the user changed it. */
export const LMSTUDIO_URL = 'http://localhost:1234'
export const OLLAMA_URL = 'http://localhost:11434'
/** A local model server's address as typed: host, optional port, optional trailing /v1 (as LM Studio shows it). */
export const SERVER_URL_RE = /^https?:\/\/[\w.-]+(:\d+)?(\/v1)?\/?$/
/** Model names a run may use; LM Studio's variants carry an @ (model@q4_k_m). */
export const MODEL_RE = /^[\w.:/@-]{1,80}$/

/** The address without trailing slash and without /v1. */
export const serverRoot = (url: string): string => url.replace(/\/+$/, '').replace(/\/v1$/, '')

/** Where a local server lists its models. */
export const modelsPath = (provider: 'ollama' | 'lmstudio'): string => (provider === 'ollama' ? '/api/tags' : '/v1/models')

/** Model names from a local server's list: Ollama /api/tags → models[].name, LM Studio /v1/models → data[].id. */
export function modelNames(provider: 'ollama' | 'lmstudio', body: unknown): string[] {
  const list = (body as Record<string, unknown> | null)?.[provider === 'ollama' ? 'models' : 'data']
  if (!Array.isArray(list)) return []
  return list.flatMap((m) => {
    const name = (m as Record<string, unknown> | null)?.[provider === 'ollama' ? 'name' : 'id']
    // LM Studio lists its built-in embedding model too; it cannot answer the agents.
    return typeof name === 'string' && MODEL_RE.test(name) && !(provider === 'lmstudio' && /embed/i.test(name)) ? [name] : []
  }).slice(0, 500)
}

/** Where a local provider's server listens: as set, else its default. */
export const localUrlOf = (provider: ProviderId, c: { ollamaUrl?: string; lmstudioUrl?: string }): string => (provider === 'lmstudio' ? c.lmstudioUrl || LMSTUDIO_URL : c.ollamaUrl || OLLAMA_URL)

/** The local server address a run takes along (PC window and phone alike); none when unset, so the default applies. */
export function serverUrlFor(c: { provider: ProviderId; ollamaUrl?: string; lmstudioUrl?: string }): { ollamaUrl?: string; lmstudioUrl?: string } {
  if (c.provider === 'ollama' && c.ollamaUrl) return { ollamaUrl: c.ollamaUrl }
  if (c.provider === 'lmstudio' && c.lmstudioUrl) return { lmstudioUrl: c.lmstudioUrl }
  return {}
}

/** The same address as one `serverUrl`, the field the own analysis (RunRequest) knows. */
export const serverUrlOf = (c: Parameters<typeof serverUrlFor>[0]): { serverUrl?: string } => {
  const u = serverUrlFor(c)
  const serverUrl = u.ollamaUrl ?? u.lmstudioUrl
  return serverUrl ? { serverUrl } : {}
}

/**
 * Provider name and extra environment for the Python bridge. TradingAgents knows LM Studio as its generic
 * OpenAI-compatible endpoint, which has no address of its own: without one the default is used.
 */
export function bridgeLlm(provider: ProviderId, urls: { ollamaUrl?: string; lmstudioUrl?: string }): { provider: string; env: Record<string, string> } {
  // Where TradingAgents sends the data, also set per model tier, from the user's environment or a .env it finds above
  // its folder (TradingAgents' own CLI writes one): emptied, as TradingAgents skips empty values and the .env fills only
  // unset ones. Otherwise a run picked as "local" could go to a cloud provider, or a cloud key to a foreign address.
  const env: Record<string, string> = {}
  for (const k of ['LLM_PROVIDER', 'DEEP_THINK_LLM', 'QUICK_THINK_LLM', 'DEEP_THINK_PROVIDER', 'QUICK_THINK_PROVIDER', 'DEEP_THINK_BACKEND_URL', 'QUICK_THINK_BACKEND_URL', 'LLM_BACKEND_URL'])
    env['TRADINGAGENTS_' + k] = ''
  if (provider === 'lmstudio') return { provider: 'openai_compatible', env: { ...env, TRADINGAGENTS_LLM_BACKEND_URL: serverRoot(urls.lmstudioUrl || LMSTUDIO_URL) + '/v1' } }
  if (provider === 'ollama' && urls.ollamaUrl) return { provider, env: { ...env, OLLAMA_BASE_URL: serverRoot(urls.ollamaUrl) + '/v1' } }
  return { provider, env }
}

/** What the analysis tab in the forecast menu shows. */
export type AnalysisLage = 'pair' | 'pcOff' | 'checking' | 'notInstalled' | 'running' | 'noKey' | 'ready'

/** The phone's link to the PC comes first (it runs the analysis); `installed` is undefined while the status loads. */
export function analysisLage(o: {
  mobile: boolean
  pc: 'none' | 'online' | 'offline'
  installed: boolean | undefined
  hasKey: boolean
  running: boolean
}): AnalysisLage {
  if (o.mobile && o.pc === 'none') return 'pair'
  if (o.mobile && o.pc === 'offline') return 'pcOff'
  if (o.installed === undefined) return 'checking'
  if (!o.installed) return 'notInstalled'
  if (o.running) return 'running'
  return o.hasKey ? 'ready' : 'noKey'
}

/** Where the own AI analysis stands, for the KI menu and its panel. */
export type AiLage = 'pcOff' | 'checking' | 'noKey' | 'ownNoKey' | 'running' | 'ready'

/**
 * `route`: the phone's way ('own': it runs it itself, so `hasKey` is about its own key), 'none' until known.
 * `hasKey` is undefined while asking and null when the PC gave no answer.
 */
export function aiLage(o: {
  mobile: boolean
  pc: 'none' | 'online' | 'offline'
  route: 'pc' | 'own' | 'none'
  hasKey: boolean | undefined | null
  running: boolean
}): AiLage {
  if (o.running) return 'running'
  if (o.mobile) {
    if (o.route === 'own') return o.hasKey === undefined ? 'checking' : o.hasKey ? 'ready' : 'ownNoKey'
    // Not asked yet, or just unpaired and about to be asked again.
    if (o.route === 'none' || o.pc === 'none') return 'checking'
    if (o.pc === 'offline') return 'pcOff'
  }
  if (o.hasKey === undefined) return 'checking'
  if (o.hasKey === null) return 'pcOff'
  return o.hasKey ? 'ready' : 'noKey'
}

/** Keys KandleOS can store besides the providers' own: FRED (free macro data). */
export const EXTRA_KEYS = { fred: 'FRED_API_KEY' } as const

/** Environment variable for a stored key name, or null when there is none (e.g. local models). */
export function keyEnvFor(name: string): string | null {
  // Own keys only: `in` would also accept inherited names like "constructor".
  if (Object.hasOwn(EXTRA_KEYS, name)) return EXTRA_KEYS[name as keyof typeof EXTRA_KEYS]
  return PROVIDERS.find((p) => p.id === name)?.keyEnv ?? null
}

/** Blanks the values of key-, token- and secret-like variables of `env` in `text` (bridge errors reach every paired phone).
 *  shortcut: whole values only, not a quoted part of one; a provider that echoes half a key slips through. */
export function hideSecrets(text: string, env: Record<string, string | undefined>): string {
  const secrets = Object.entries(env)
    // Short values would blank ordinary words of the message.
    .filter(([name, value]) => value && value.length >= 8 && /KEY|TOKEN|SECRET|PASSWORD/i.test(name))
    .map(([, value]) => value!)
    // Longest first: a shorter secret inside a longer one must not leave the rest of it visible.
    .sort((a, b) => b.length - a.length)
  for (const value of secrets) text = text.replaceAll(value, '***')
  return text
}

export const ANALYSTS = [
  ['market', msg('Markt & Technik')],
  ['social', msg('Stimmung')],
  ['news', msg('Nachrichten')],
  ['fundamentals', msg('Fundamentaldaten')]
] as const
export type AnalystId = (typeof ANALYSTS)[number][0]

/** A run's stages in order; `nodes` are the TradingAgents graph nodes that belong to it. */
export const STAGES = [
  { id: 'analysts', label: msg('Analysten sammeln Daten'), nodes: ['Market Analyst', 'Social Media Analyst', 'Sentiment Analyst', 'News Analyst', 'Fundamentals Analyst'] },
  { id: 'debate', label: msg('Bull- und Bear-Debatte'), nodes: ['Bull Researcher', 'Bear Researcher'] },
  { id: 'plan', label: msg('Research-Manager entscheidet'), nodes: ['Research Manager'] },
  { id: 'trader', label: msg('Trader plant den Trade'), nodes: ['Trader'] },
  { id: 'risk', label: msg('Risiko-Debatte'), nodes: ['Aggressive Analyst', 'Neutral Analyst', 'Conservative Analyst'] },
  { id: 'portfolio', label: msg('Portfolio-Manager urteilt'), nodes: ['Portfolio Manager'] }
] as const

/** Stage index of a graph node; analyst names vary a little, so any "... Analyst" before the debate counts. */
export function stageOf(node: string): number {
  const i = STAGES.findIndex((s) => (s.nodes as readonly string[]).includes(node))
  if (i >= 0) return i
  return /Analyst$/.test(node) ? 0 : -1
}

/** Ticker and asset type for TradingAgents: Binance pairs become Yahoo pairs (BTCUSDT → BTC-USD). */
export function agentsTicker(symbol: string): { ticker: string; assetType: 'stock' | 'crypto' } {
  if (!isCrypto(symbol)) return { ticker: symbol, assetType: 'stock' }
  const quote = cryptoQuoteAsset(symbol)
  const base = symbol.slice(0, -quote.length)
  return { ticker: `${base}-${/^(USDT|USDC|FDUSD)$/.test(quote) ? 'USD' : quote}`, assetType: 'crypto' }
}

export const RATINGS = ['Buy', 'Overweight', 'Hold', 'Underweight', 'Sell'] as const
export type Rating = (typeof RATINGS)[number]

export interface Decision {
  rating: Rating | null
  summary: string
  thesis: string
  priceTarget: number | null
  horizon: string
  action: 'Buy' | 'Hold' | 'Sell' | null
  entry: number | null
  stopLoss: number | null
  sizing: string
}

/**
 * Value of a "**Label**: value" line, up to a blank line before the next label; the labels stay English whatever language the
 * texts are in. The next label is looked for on its own: one pattern for all of it took minutes on a report of blank lines.
 */
function field(text: string, label: string): string {
  const m = new RegExp(`\\*\\*${label}\\*\\*\\s*:\\s*`).exec(text)
  const rest = m ? text.slice(m.index + m[0].length) : ''
  let end = rest.length
  for (const next of rest.matchAll(/\n(?:\*\*[A-Z][A-Za-z ]+\*\*\s*:|FINAL TRANSACTION PROPOSAL)/g)) {
    const before = rest.slice(0, next.index)
    if (!before.slice(before.trimEnd().length).includes('\n')) continue
    end = next.index
    break
  }
  const value = rest.slice(0, end).trim()
  return /^(not provided|none|n\/a)$/i.test(value) ? '' : value
}

/**
 * First number in a value like "$360", "1,234.5" or – with German texts – "123,45 €" and "1.234,56 €".
 * The last separator is the decimal one, unless it is repeated or followed by exactly three digits
 * after a comma ("1,234", "1.234.567"): then it groups thousands.
 */
function price(value: string): number | null {
  const m = /-?\d[\d.,]*/.exec(value)
  if (!m) return null
  const s = m[0].replace(/[.,]$/, '')
  const sep = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','))
  const c = s[sep]
  const grouping = sep < 0 || s.split(c).length > 2 || (c === ',' && s.length - sep - 1 === 3)
  const n = grouping ? Number(s.replace(/[.,]/g, '')) : Number(s.slice(0, sep).replace(/[.,]/g, '') + '.' + s.slice(sep + 1))
  return Number.isFinite(n) ? n : null
}

/** The Portfolio Manager's and the Trader's results as numbers, taken before TradingAgents renders them. */
export interface Structured {
  decision?: { rating: Rating | null; priceTarget: number | null; timeHorizon: string | null }
  trader?: { action: 'Buy' | 'Hold' | 'Sell' | null; entryPrice: number | null; stopLoss: number | null }
}

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
const short = (v: unknown): string | null => (typeof v === 'string' && v.length <= 200 ? v : null)
const ACTIONS = ['Buy', 'Hold', 'Sell'] as const

/** Checks structured results (as saved, camelCase); invalid values become null, nothing usable gives undefined. */
export function parseStructured(v: unknown): Structured | undefined {
  if (!isObj(v)) return undefined
  const out: Structured = {}
  const d = v.decision
  const tr = v.trader
  if (isObj(d))
    out.decision = {
      rating: RATINGS.find((r) => r === d.rating) ?? null,
      priceTarget: positive(d.priceTarget),
      timeHorizon: short(d.timeHorizon)
    }
  if (isObj(tr))
    out.trader = { action: ACTIONS.find((a) => a === tr.action) ?? null, entryPrice: positive(tr.entryPrice), stopLoss: positive(tr.stopLoss) }
  return out.decision || out.trader ? out : undefined
}

/** The bridge's snake_case results (TradingAgents' field names), checked. */
export function structuredFromBridge(v: unknown): Structured | undefined {
  if (!isObj(v)) return undefined
  const d = isObj(v.decision) ? v.decision : undefined
  const tr = isObj(v.trader) ? v.trader : undefined
  return parseStructured({
    ...(d && { decision: { rating: d.rating, priceTarget: d.price_target, timeHorizon: d.time_horizon } }),
    ...(tr && { trader: { action: tr.action, entryPrice: tr.entry_price, stopLoss: tr.stop_loss } })
  })
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** The bridge's "done" line, field by field: only strings as reports (short keys), numbers as stats. */
export function doneFromBridge(v: unknown, env: Record<string, string | undefined> = {}): {
  rating: string
  reports: Record<string, string>
  stats: { calls: number; tokensIn: number; tokensOut: number }
  structured?: unknown
} {
  const d = isObj(v) ? v : {}
  const reports = isObj(d.reports) ? d.reports : {}
  const stats = isObj(d.stats) ? d.stats : {}
  // Cut to the limits of shared/savedAnalysis.ts: longer, a backup or the phone would drop the whole analysis.
  return {
    rating: typeof d.rating === 'string' ? d.rating.trim().slice(0, 40) : '',
    reports: Object.fromEntries(
      Object.entries(reports)
        .filter((e): e is [string, string] => /^\w{1,40}$/.test(e[0]) && typeof e[1] === 'string')
        // A report may quote an error with a key in it, and reports go to the phone and into backups.
        .map(([k, r]) => [k, hideSecrets(r, env).slice(0, 500_000)])
    ),
    stats: { calls: count(stats.calls), tokensIn: count(stats.tokensIn), tokensOut: count(stats.tokensOut) },
    structured: d.structured
  }
}

/** The decision of a saved analysis: structured values where TradingAgents gave them, the text otherwise. */
export function decisionOf(reports: Record<string, string>, rating: string, structured?: Structured): Decision {
  const d = parseDecision(reports.decision ?? '', reports.trader ?? '', rating)
  const p = structured?.decision
  const tr = structured?.trader
  return {
    ...d,
    rating: p?.rating ?? d.rating,
    priceTarget: p?.priceTarget ?? d.priceTarget,
    horizon: p?.timeHorizon ?? d.horizon,
    action: tr?.action ?? d.action,
    entry: tr?.entryPrice ?? d.entry,
    stopLoss: tr?.stopLoss ?? d.stopLoss
  }
}

/** Reads the Portfolio Manager's decision and the Trader's proposal (TradingAgents' rendered markdown). */
export function parseDecision(decision: string, trader: string, rating?: string): Decision {
  // Rating and action are one word; whatever follows on later lines is not part of them.
  const word = (v: string) => v.split('\n')[0].replace(/\*/g, '').trim().toLowerCase()
  const asRating = (v: string): Rating | null => RATINGS.find((r) => r.toLowerCase() === word(v)) ?? null
  const action = word(field(trader, 'Action'))
  return {
    rating: asRating(rating ?? '') ?? asRating(field(decision, 'Rating')),
    summary: field(decision, 'Executive Summary'),
    thesis: field(decision, 'Investment Thesis'),
    priceTarget: price(field(decision, 'Price Target')),
    horizon: field(decision, 'Time Horizon'),
    action: (['Buy', 'Hold', 'Sell'] as const).find((a) => a.toLowerCase() === action) ?? null,
    entry: price(field(trader, 'Entry Price')),
    stopLoss: price(field(trader, 'Stop Loss')),
    sizing: field(trader, 'Position Sizing')
  }
}
