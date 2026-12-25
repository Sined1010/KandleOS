// One run of the own analysis: data up to the cut-off → fact sheet → the model writes → figures checked. The rating
// adds a counter-review and an entry in the decision book; the thesis review re-reads a saved analysis.
// Everything it needs from outside comes in as RunDeps, so it runs in tests without network or Electron
// (analysis.ts wires the real sources). The window or a phone sends the request: it is checked here.
import { eventsAsOf } from '../data/analysisData.ts'
import { answerTokens, isLocalContext, LOCAL_CONTEXT, MODEL_RE, PROVIDERS, RATINGS, runsLocally, SERVER_URL_RE, type ProviderId, type Rating } from '../shared/agents.ts'
import type { SummaryRow } from '../shared/archive.ts'
import { asOfDay, isGap, type Daily, type Gap } from '../shared/analysis/asof.ts'
import { BOOK_VERSION, giveUpAt, horizonsOf, isDevice, isLate, settleBook, type BookEntry, type BookKind } from '../shared/analysis/book.ts'
import { fillBalance, fillBalanceShort } from '../shared/analysis/balance.ts'
import { fillKeyFigures } from '../shared/analysis/keyFigures.ts'
import { benchmarkFor, commonBenchmark, GERMAN, secEligible, type MethodId } from '../shared/analysis/coverage.ts'
import { aboutQuote, addFact, addIfFits, contextBudget, estimateTokens, fitsContext, limitList, limitNote, newSheet, sourceList, type FactSheet } from '../shared/analysis/facts.ts'
import { fillValuation, weeklyBeta } from '../shared/analysis/implied.ts'
import { isAdr, type MarketCap } from '../shared/analysis/marketCap.ts'
import { figuresOf, fillPeers, PEERS, peerTable } from '../shared/analysis/peers.ts'
import { fillAbout, fillMaster, fillProfile, nameNote } from '../shared/analysis/profile.ts'
import { fillQuarter } from '../shared/analysis/quarter.ts'
import { fillFiling } from '../shared/analysis/filing.ts'
import { addTermNotes } from '../shared/analysis/terms.ts'
import { groupTitle } from '../shared/sec/filingText.ts'
import { atYear, isFinance, knownAt, normalize, type Fundamentals } from '../shared/sec/normalize.ts'
import type { SecInsider } from '../shared/sec/form4.ts'
import { quarterOf, type Quarter } from '../shared/sec/quarter.ts'
import type { SecCompany, SecMaster } from '../data/sec/company.ts'
import type { Candidate } from '../data/sec/peers.ts'
import type { SecRisks } from '../data/sec/filing.ts'
import { acceptLesson, fillLessons, lessonHorizon, lessonMessages, LESSONS_PER_RUN, visibleLessons, type LessonTries } from '../shared/analysis/lessons.ts'
import { compareSheet, dedupeNotes, fillRisk, fillTechnical, riskSheet, technicalSheet, withInsider, type Events } from '../shared/analysis/methods.ts'
import { ALLOWED, ALLOWED_WITH_UNIT, checkNumbers } from '../shared/analysis/numberCheck.ts'
import { fillMarket, fillRates } from '../shared/analysis/rates.ts'
import { rateCurrency, type Rates } from '../shared/analysis/rateCurrency.ts'
import { FETCH_REASONS, FOLLOW_UP, SECTION_TOOL, TOOLS } from '../shared/analysis/tools.ts'
import { counterMessages, reviseMessages, WEIGHING, writeMessages } from '../shared/analysis/prompts.ts'
import { directionOf } from '../shared/analysis/simple.ts'
import { HORIZON_LABEL, readRating, type RatingResult } from '../shared/analysis/rating.ts'
import { WATCH_MAX, WATCH_MIN, watchlistSheet } from '../shared/analysis/watchlist.ts'
import { fillScenarios, scenarioPlan } from '../shared/analysis/scenarios.ts'
import type { EventsResult } from '../shared/events.ts'
import { t } from '../shared/i18n.ts'
import { fixed } from '../renderer/src/lib/format.ts'
import { isCrypto, SYMBOL_RE, tooDeep } from '../shared/types.ts'
import type { Book } from '../shared/analysis/bookStore.ts'
import { followUp, type FollowUpDeps, type FollowUpResult } from './followUp.ts'
import { capOf, findPeers, tooOld } from './peerRun.ts'
import { costOf, type ChatMessage, type ChatRequest, type ChatResult, type ToolRequest, type ToolStep } from './llm.ts'
import type { ToolsAnswer } from './toolModels.ts'

export type Step = 'data' | 'compute' | 'fetch' | 'write' | 'counter' | 'revise' | 'check' | 'lessons' | 'settle'

/** The cut-off is now unless `asOf` is set (replay, only with the replay book); a thesis review keeps its source's. */
export interface RunRequest {
  method: MethodId
  symbols: string[]
  provider: ProviderId
  model: string
  serverUrl?: string
  /** Default `live`. */
  book?: 'live' | 'test' | 'replay'
  /** Replay: the past cut-off in Unix seconds; comes together with `book: 'replay'`, never with a thesis review. */
  asOf?: number
  /** Default false, as `forecastRun.calibrate`. */
  calibrate?: boolean
  /** The saved analysis a thesis review checks. */
  sourceId?: string
  /** Default true: the model may fetch more figures before it writes (not for thesis, scenarios, watchlist). */
  followUp?: boolean
  /** A watchlist run only: the user's watchlist folder it is saved under. */
  folderId?: string
  /** Company data in the rating are on by default; off only in the test book (the check for a lean, task 12). */
  companyData?: false
  /** The user's setting for a local model when its server does not report the loaded length (default 16 000). */
  localContext?: number
  /** Method `peers` only: the compared firms chosen by hand (3 to 10 symbols) instead of the automatic list. */
  peers?: string[]
}

export interface RunDeps {
  daily(symbol: string, asOf: number): Promise<Daily | Gap>
  events(symbol: string): Promise<EventsResult>
  /** The interest-rate situation of a currency as published at the cut-off. */
  rates(asOf: number, currency: 'USD' | 'EUR'): Promise<Rates | Gap>
  chat(req: ChatRequest): Promise<ChatResult>
  chatTools(req: ToolRequest): Promise<ToolStep>
  /** Resolves once the provider may be asked again after a 429 (http() pauses it), or on a cancel. */
  waitForModel(req: Pick<ChatRequest, 'provider' | 'model' | 'serverUrl'>): Promise<void>
  canUseTools(provider: ProviderId, model: string, serverUrl?: string): Promise<ToolsAnswer>
  forecast(series: number[][], groups: number[]): Promise<number[][][]>
  /** Whether the forecast model is on disk: an analysis never downloads it. */
  modelReady(): Promise<boolean>
  record(key: string): Promise<SummaryRow | null>
  saved(symbol: string, id: string): Promise<NewAnalysis | null>
  book(kind: BookKind): Book
  lessonTries: LessonTries
  /** Milliseconds. */
  now(): number
  lang(): 'de' | 'en'
  onStep(s: Step): void
  cancelled(): boolean
  appVersion: string
  /** The company's SEC data (only the tags normalize reads). */
  company(symbol: string): Promise<SecCompany | Gap>
  /** Insider dealings reported to the SEC in the 90 days before the cut-off. */
  insider(symbol: string, asOf: number): Promise<SecInsider | Gap>
  /** The company description in words (foreign text of today: a replay never asks for it). */
  description(symbol: string): Promise<string | Gap>
  /** 10-year yield of the reporting currency up to the cut-off (US Treasury, ECB). */
  tenYear(asOf: number, currency: string): Promise<{ pct: number; date: string } | Gap>
  /** ECB reference rate: units of `to` per 1 `from` on `day` (last rate up to it). */
  fx(from: string, to: string, day: string): Promise<{ rate: number; date: string } | Gap>
  /** All splits after `day`, from the source the prices came from (Daily.source). */
  splitFactor(symbol: string, day: string, source: string, zone?: string): Promise<number | Gap>
  /** US firms of the same industry (three digits) with their revenue in that calendar year; `revenue`: the firm's own in USD. */
  candidates(sic: number, year: number, revenue: number): Promise<Candidate[] | Gap>
  /** The rating's limit for the search of similar companies (phone without PC). */
  peerLimitMs?: number
  /** The length a local model is loaded with, as its server reports it; null for cloud providers or when unknown. */
  contextLength(provider: ProviderId, model: string, serverUrl?: string): Promise<number | null>
  /** The risk lists of the newest annual report known at the cut-off and of the year before. */
  risks(symbol: string, asOf: number): Promise<SecRisks | Gap>
  /** The MD&A reason sentences of the report with this accession number. */
  reasons(symbol: string, accn: string, asOf: number): Promise<string[] | Gap>
  /** Tests only: the fact sheet's token budget instead of the one from the context length. */
  tokenBudget?: number
  /** Whether this device pays for the lesson of an entry (phone: only its own entries that its PC lacks); missing: for every entry. */
  mine?(kind: BookKind, id: string): Promise<boolean>
  /** The reason of the scenario gap when the model is not ready (default: the PC text). */
  noModelReason?: string
}

/** The new fields are optional, so files of stage 1a still list. */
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
  /** `misquoted`: quotes not found in the sheet's foreign text; absent in files before stage 2-4c. */
  check: { untagged: number; mismatched: number; misquoted?: number }
  stop: ChatResult['stop']
  tokens: { in: number; out: number }
  appVersion: string
  /** The model's text after `readRating`, without marks; for a rating its first text (the draft). */
  raw?: string
  rating?: RatingResult
  /** 2: the rating is the direction of the price itself; absent in older files. */
  ratingVersion?: 2
  book?: BookKind
  bookEntry?: boolean
  sourceId?: string
  counter?: { untagged: number; mismatched: number; failed?: string }
  /** Rating with a final report (stage 2-5): the checked draft and counter-review, kept apart, and the draft's count. */
  draftReport?: string
  counterReport?: string
  draftCheck?: { untagged: number; mismatched: number; misquoted: number }
  /** The final report goes against the direction of both draft and counter-review. */
  turned?: true
  followUp?: FollowUpResult
  folderId?: string
  /** A run with a past cut-off (replay): its text may know later events. */
  replay?: true
  /** PC: taken over from a phone. Phone: an own run in the list it shares with the PC's. */
  from?: 'phone'
  /** PC: when it took the run over (ms). */
  gotAt?: number
  /** PC: from which phone, as BookEntry.device. */
  device?: string
  /** Only in the phone's lists (analysisView.ts), never saved: whether the paired PC has this run. */
  atPc?: boolean
}

export const METHODS: MethodId[] = ['technical', 'risk', 'compare', 'watchlist', 'scenarios', 'rating', 'thesis', 'balance', 'valuation', 'profile', 'peers', 'quarter', 'filing']

const isRating = (v: unknown): v is Rating => RATINGS.includes(v as Rating)
const isCount = (c: unknown): boolean =>
  !!c && typeof c === 'object' && (['untagged', 'mismatched', 'misquoted'] as const).every((k) => Number.isInteger((c as Record<string, unknown>)[k]) && ((c as Record<string, number>)[k] >= 0))
const textOrNone = (v: unknown) => v == null || typeof v === 'string'

/** A saved rating the panel can show: known ratings and horizon, the sentences text or absent (older files lack the risk). */
function checkRating(r: RatingResult | undefined): boolean {
  if (r === undefined) return true
  return !!r && typeof r === 'object' && isRating(r.final) && (r.draft == null || isRating(r.draft)) && (r.counter == null || isRating(r.counter)) && (r.horizon == null || Object.hasOwn(HORIZON_LABEL, r.horizon)) && textOrNone(r.reason) && textOrNone(r.risk)
}

/** The saved company description: absent, or as fillAbout writes it. Anything else could leave its frame on the sheet a model reads. */
function checkAbout(a: FactSheet['about']): boolean {
  const line = (x: unknown, max: number) => typeof x === 'string' && x.length <= max && !/[<>\p{Cc}\u2028\u2029]/u.test(x)
  return a === undefined || (!!a && typeof a === 'object' && line(a.text, 1300) && line(a.source, 40) && typeof a.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.date))
}

/** The saved excerpts of SEC reports: absent, or at most 5 framed lines as fillFiling writes them. */
function checkReading(a: FactSheet['reading']): boolean {
  const line = (x: unknown, max: number) => typeof x === 'string' && x.length <= max && !/<<<|>>>|[\p{Cc}\p{Cf}\u2028\u2029]/u.test(x)
  return a === undefined || (Array.isArray(a) && a.length <= 5 && a.every((r) => !!r && typeof r === 'object' && line(r.title, 120) && line(r.source, 60) && line(r.text, 13000) && typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date)))
}

/** What reading a saved run throws that this app does not know, such as one of a newer app: it is there, and stays as it is. */
export const UNKNOWN_RUN = 'unknown run'

/**
 * A saved file counts as an analysis only when what the model, the number check and the panel read from it is
 * well-formed. `raw` is absent in stage 1a files; a thesis review refuses those itself.
 */
export function checkSaved(v: unknown): NewAnalysis | null {
  const a = v as NewAnalysis | null
  const sh = a?.sheet
  const ok =
    a?.format === 1 &&
    METHODS.includes(a.method) &&
    typeof a.id === 'string' &&
    SOURCE_ID_RE.test(a.id) &&
    Array.isArray(a.symbols) &&
    a.symbols.length > 0 &&
    a.symbols.every((x) => typeof x === 'string' && SYMBOL_RE.test(x)) &&
    (a.raw === undefined || typeof a.raw === 'string') &&
    typeof a.report === 'string' &&
    !!a.check &&
    Number.isFinite(a.check.untagged) &&
    Number.isFinite(a.check.mismatched) &&
    (a.check.misquoted === undefined || Number.isFinite(a.check.misquoted)) &&
    checkRating(a.rating) &&
    // Stage 2-5 (rating with a final report); absent in older files.
    (a.draftReport === undefined || typeof a.draftReport === 'string') &&
    (a.counterReport === undefined || typeof a.counterReport === 'string') &&
    (a.draftCheck === undefined || isCount(a.draftCheck)) &&
    (a.turned === undefined || a.turned === true) &&
    !!sh &&
    typeof sh === 'object' &&
    METHODS.includes(sh.method) &&
    (sh.lang === 'de' || sh.lang === 'en') &&
    (a.replay === undefined || a.replay === true) &&
    (a.folderId === undefined || (typeof a.folderId === 'string' && FOLDER_ID_RE.test(a.folderId))) &&
    Number.isFinite(a.asOf) &&
    Array.isArray(sh.notes) &&
    sh.notes.every((n) => typeof n === 'string') &&
    (sh.limits === undefined || (Array.isArray(sh.limits) && sh.limits.every((n) => typeof n === 'string'))) &&
    checkAbout(sh.about) &&
    checkReading(sh.reading) &&
    Array.isArray(sh.facts) &&
    sh.facts.every((f) => !!f && Number.isInteger(f.id) && Number.isFinite(f.value) && typeof f.unit === 'string' && typeof f.text === 'string' && (f.total === undefined || Number.isInteger(f.total)))
  return ok ? a : null
}

const OUTCOMES = ['added', 'none', 'refused', 'failed', 'repeat', 'limit']
const isMarks = (c: unknown) => {
  const m = c as { untagged: unknown; mismatched: unknown; misquoted?: unknown } | null
  return !!m && typeof m === 'object' && Number.isFinite(m.untagged) && Number.isFinite(m.mismatched) && (m.misquoted === undefined || Number.isFinite(m.misquoted))
}

/** A run from a backup: checkSaved plus every field the panel reads unguarded (own older files may lack them). */
export function checkImported(v: unknown): NewAnalysis | null {
  if (tooDeep(v)) return null
  const a = checkSaved(v)
  if (!a) return null
  const fu = a.followUp as { added: unknown; calls: unknown } | undefined
  const ok =
    a.sheet.gaps !== undefined &&
    Array.isArray(a.sheet.gaps) &&
    a.sheet.gaps.every((g) => !!g && typeof g.what === 'string' && typeof g.reason === 'string') &&
    a.sheet.facts.every((f) => typeof f.label === 'string' && typeof f.source === 'string' && typeof f.date === 'string') &&
    (fu === undefined ||
      (!!fu &&
        typeof fu === 'object' &&
        Number.isFinite(fu.added) &&
        Array.isArray(fu.calls) &&
        fu.calls.every((c) => !!c && typeof c.name === 'string' && typeof c.args === 'string' && OUTCOMES.includes(c.outcome)))) &&
    (a.counter === undefined || (isMarks(a.counter) && textOrNone(a.counter.failed))) &&
    Number.isFinite(a.createdAt) &&
    typeof a.model === 'string' &&
    PROVIDERS.some((p) => p.id === a.provider)
  if (!ok) return null
  if ((a.gotAt === undefined || Number.isFinite(a.gotAt)) && (a.device === undefined || isDevice(a.device))) return a
  // The PC's own notes: a broken one is no reason to lose the run.
  const { gotAt, device, ...rest } = a
  return { ...rest, ...(Number.isFinite(gotAt) && { gotAt }), ...(isDevice(device) && { device }) }
}

/** 2000-01-01: a cut-off before it is no date a person means. */
const MIN_AS_OF = 946684800
export const SOURCE_ID_RE = /^\d{4}-\d{2}-\d{2}_\d{1,15}$/
/** The ids of the watchlist folders (crypto.randomUUID()); also names the results folder, so nothing else may pass. */
export const FOLDER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const NO_EVENTS: EventsResult = { deals: [], filings: [], news: [], notes: [], fetchedAt: 0 }

/** The rates of the value's currency; any other currency or a failing source is a gap (the ratios then use 0 with a note). */
function ratesOf(d: Daily, asOf: number, deps: RunDeps): Promise<Rates | Gap> {
  const cur = rateCurrency(d.symbol, d.currency)
  const what = t('Zinslage')
  return cur ? deps.rates(asOf, cur).catch(() => ({ what, reason: t('Quelle hat nicht geantwortet') })) : Promise.resolve({ what, reason: t('Kein Zins in dieser Währung') })
}
type Fetched = { notes: string[]; followUp?: FollowUpResult }
const NOT_FETCHED: Fetched = { notes: [] }

const isPeerList = (v: unknown, own: string): boolean =>
  Array.isArray(v) && v.length >= PEERS.min && v.length <= PEERS.max && new Set(v).size === v.length && v.every((s) => typeof s === 'string' && SYMBOL_RE.test(s) && secEligible(s) && s !== own)

export function checkRunRequest(v: unknown): RunRequest {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const symbols = Array.isArray(r.symbols) ? r.symbols : []
  const count =
    r.method === 'compare' ? symbols.length >= 2 && symbols.length <= 5 : r.method === 'watchlist' ? symbols.length >= WATCH_MIN && symbols.length <= WATCH_MAX : symbols.length === 1
  const ok =
    METHODS.includes(r.method as MethodId) &&
    count &&
    symbols.every((s) => typeof s === 'string' && SYMBOL_RE.test(s)) &&
    new Set(symbols).size === symbols.length &&
    PROVIDERS.some((p) => p.id === r.provider) &&
    typeof r.model === 'string' &&
    MODEL_RE.test(r.model) &&
    (r.serverUrl === undefined || (typeof r.serverUrl === 'string' && SERVER_URL_RE.test(r.serverUrl))) &&
    (r.book === undefined || r.book === 'live' || r.book === 'test' || r.book === 'replay') &&
    // The cut-off and the replay book belong together; a thesis review keeps its source's cut-off.
    (r.asOf === undefined ? r.book !== 'replay' : r.book === 'replay' && r.method !== 'thesis' && Number.isInteger(r.asOf) && (r.asOf as number) >= MIN_AS_OF) &&
    (r.calibrate === undefined || typeof r.calibrate === 'boolean') &&
    (r.followUp === undefined || typeof r.followUp === 'boolean') &&
    (r.folderId === undefined || (r.method === 'watchlist' && typeof r.folderId === 'string' && FOLDER_ID_RE.test(r.folderId))) &&
    (r.companyData === undefined || (r.companyData === false && r.book === 'test')) &&
    (r.localContext === undefined || isLocalContext(r.localContext)) &&
    (r.peers === undefined || (r.method === 'peers' && isPeerList(r.peers, symbols[0]))) &&
    (r.sourceId === undefined ? r.method !== 'thesis' : typeof r.sourceId === 'string' && SOURCE_ID_RE.test(r.sourceId))
  if (!ok) throw new Error(t('Ungültige Anfrage für die Analyse'))
  return {
    method: r.method as MethodId,
    symbols: symbols as string[],
    provider: r.provider as ProviderId,
    model: r.model as string,
    ...(r.serverUrl !== undefined && { serverUrl: r.serverUrl as string }),
    ...(r.book !== undefined && { book: r.book as 'live' | 'test' | 'replay' }),
    ...(r.asOf !== undefined && { asOf: r.asOf as number }),
    ...(r.calibrate !== undefined && { calibrate: r.calibrate as boolean }),
    ...(r.sourceId !== undefined && { sourceId: r.sourceId as string }),
    ...(r.followUp !== undefined && { followUp: r.followUp as boolean }),
    ...(r.folderId !== undefined && { folderId: r.folderId as string }),
    ...(r.companyData === false && { companyData: false as const }),
    ...(r.localContext !== undefined && { localContext: r.localContext as number }),
    ...(r.peers !== undefined && { peers: r.peers as string[] })
  }
}

/** Values asked in one settling; their indexes come on top. */
const SETTLE_VALUES = 50
/** Of these, so many by chance: values that never settle (delisted) must not keep all others waiting. */
const SETTLE_ANY = 10
/** When a value had its turn, of many: one still open goes behind those that had none since. */
// shortcut: forgotten at the end of the app, keep it on disk if someone has over 40 own values that never settle.
const turns = new Map<string, number>()
let turnNo = 0

/**
 * The entries of the values whose turn it is; a result cannot be due before `h` days are over. Values this device has the
 * source of (`able`) before others, its own before those of phones, then the longest without a turn, then the longest due.
 */
async function itsTurn(book: Book, open: BookEntry[], now: number, able: (e: BookEntry) => boolean): Promise<BookEntry[]> {
  if (new Set(open.map((e) => e.symbol)).size <= SETTLE_VALUES) return open
  const { settled, dropped } = await book.read()
  const closed = new Set([...settled, ...dropped].map((r) => `${r.id}#${r.h}`))
  const due = new Map<string, { rank: number; at: number }>()
  for (const e of open) {
    const at = Math.min(...horizonsOf(e).filter((h) => !closed.has(`${e.id}#${h}`)).map((h) => e.baseTime + h * 86400))
    if (at > now) continue
    const rank = !able(e) ? 2 : e.from === 'phone' ? 1 : 0
    const v = due.get(e.symbol)
    due.set(e.symbol, { rank: Math.min(rank, v?.rank ?? rank), at: Math.min(at, v?.at ?? at) })
  }
  const key = (symbol: string) => `${open[0].book}#${symbol}`
  const last = (symbol: string) => turns.get(key(symbol)) ?? 0
  const values = [...due].sort(([a, x], [b, y]) => x.rank - y.rank || last(a) - last(b) || x.at - y.at).map(([symbol]) => symbol)
  const turn = new Set(values.splice(0, SETTLE_VALUES - SETTLE_ANY))
  while (turn.size < SETTLE_VALUES && values.length) {
    // By chance too, one without a source comes only when no other is left.
    const n = values.findIndex((s) => due.get(s)!.rank === 2)
    turn.add(values.splice(Math.floor(Math.random() * (n > 0 ? n : values.length)), 1)[0])
  }
  turnNo++
  for (const s of turn) turns.set(key(s), turnNo)
  return open.filter((e) => turn.has(e.symbol))
}

/**
 * Settles the due entries of a book against fresh candles; `now` in Unix seconds, as the book's times. Each symbol
 * (value or index) is asked once, of many values only some (itsTurn); an error leaves its entry pending for the next run.
 * `stopped`: ends it early, what is written stays. `able`: whether this device has the source of an entry.
 */
export async function settleDue(book: Book, open: BookEntry[], daily: (symbol: string) => Promise<Daily | Gap>, now: number, stopped: () => boolean = () => false, able: (e: BookEntry) => boolean = () => true): Promise<void> {
  const due = await itsTurn(book, open, now, able)
  // All loads first: a failed symbol only counts as gone when another symbol of its own source loaded, so being
  // offline, or one source being down while another answers, drops nothing.
  const loaded = new Map<string, Daily | null>()
  const symbols = [...new Set(due.flatMap((e) => (e.bench ? [e.symbol, e.bench] : [e.symbol])))]
  await inGroups(symbols, 4, async (s) => void (stopped() || loaded.set(s, await daily(s).then((d) => (isGap(d) ? null : d), () => null))))
  const reachable = (source: string | null) => [...loaded.values()].some((d) => d?.source === source)
  for (const e of due) {
    if (stopped()) return
    try {
      const value = loaded.get(e.symbol)
      if (!value) {
        // A value that cannot be loaded any more (delisted) is given up as settleBook would.
        if (reachable(e.source)) for (const h of horizonsOf(e)) if (now > giveUpAt(e, h)) await book.settle(e.id, h, 'unsettleable')
        continue
      }
      // Prices or an index from another source (e.g. a quiet fall-back from Finnhub to Yahoo), or a missing index, wait
      // while their own source answered nothing this run; once it answered, settleBook gives them up after BOOK_GIVE_UP.
      if (value.source !== e.source && !reachable(e.source)) continue
      const bench = e.bench ? (loaded.get(e.bench) ?? null) : null
      if (e.bench && bench?.source !== e.benchSource && !reachable(e.benchSource)) continue
      // book.settle ignores a horizon that is already closed.
      for (const h of horizonsOf(e)) {
        const r = settleBook(e, h, value, bench, now)
        if (r !== 'pending') await book.settle(e.id, h, r)
      }
    } catch {
      // One entry must not keep the others from settling.
    }
  }
}

/** Runs fn over items with at most size calls at once; the results keep the order of the items. */
export async function inGroups<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))))
  return out
}

/** What the model requests of a run used; `unsure`: one got no answer and may be billed all the same. */
export interface Used {
  in: number
  out: number
  unsure?: boolean
}

/** Counts what every request used, also one that failed: its answer is billed too. */
const counted = <R, A extends { tokensIn: number; tokensOut: number }>(ask: (r: R) => Promise<A>, used: Used) => async (r: R): Promise<A> => {
  const add = (tin: number, out: number) => {
    used.in += tin
    used.out += out
  }
  try {
    const a = await ask(r)
    add(a.tokensIn, a.tokensOut)
    return a
  } catch (e) {
    const cost = costOf(e)
    if (!cost) used.unsure = true
    else if (cost !== 'none') add(cost.in, cost.out)
    throw e
  }
}

/** The error of a failed run with what it cost, each on a line of its own (the panel keeps line breaks); also after a cancel. */
export function withCost(e: Error, used: Used): Error {
  const lines = [e.message]
  if (used.unsure && !e.message.includes(t('Keine Antwort vom Server. Die Anfrage kann beim Anbieter trotzdem Geld kosten.'))) lines.push(t('Eine fehlgeschlagene Anfrage kann beim Anbieter trotzdem Geld kosten.'))
  if (used.in + used.out > 0) lines.push(t('Bereits verbrauchte Tokens (werden berechnet): {in} ein, {out} aus', { in: fixed(used.in, 0), out: fixed(used.out, 0) }))
  return lines.length > 1 ? new Error(lines.join('\n')) : e
}

/** `used`: for the caller, who learns from it what a failed run cost (withCost). */
export async function runAnalysis(reqArg: unknown, from: RunDeps, used: Used = { in: 0, out: 0 }): Promise<NewAnalysis> {
  const deps: RunDeps = { ...from, chat: counted(from.chat, used), chatTools: counted(from.chatTools, used) }
  const req = checkRunRequest(reqArg)
  const sec = req.method === 'balance' || req.method === 'valuation' || req.method === 'profile' || req.method === 'peers' || req.method === 'quarter' || req.method === 'filing'
  // The same reason as the coverage row, before any data is loaded.
  if (sec && !secEligible(req.symbols[0])) throw new Error(t('Firmendaten nur für Firmen mit US-Börsenmeldung (SEC)'))
  const createdAt = deps.now()
  if (req.asOf !== undefined && req.asOf > createdAt / 1000) throw new Error(t('Ungültige Anfrage für die Analyse'))
  const lang = deps.lang()
  // shortcut: a cancel takes effect between steps only; http() has no abort signal, add one if local runs hang too long.
  const step = (s: Step) => {
    if (deps.cancelled()) throw new Error(t('Analyse abgebrochen'))
    deps.onStep(s)
  }
  // The day of the run, also for a thesis review, so the saved list (sorted by name) keeps it among the newest.
  const id = `${asOfDay(Math.floor(createdAt / 1000))}_${createdAt}`
  const ask = async (messages: ChatMessage[], effort?: 'low'): Promise<ChatResult> => {
    const r = { provider: req.provider, model: req.model, messages, maxTokens: answerTokens(req.provider, req.model), serverUrl: req.serverUrl, effort }
    try {
      return await deps.chat(r)
    } catch (e) {
      // Refused for too many requests, which costs nothing: what is paid already must not be lost over a pause.
      if (costOf(e) !== 'none' || !/ HTTP 429\b/.test((e as Error).message)) throw e
      await deps.waitForModel(req).catch(() => {})
      if (deps.cancelled()) throw Object.assign(new Error(t('Analyse abgebrochen')), { cost: 'none' })
      return deps.chat(r)
    }
  }
  const done = (asOf: number, sheet: FactSheet, answer: ChatResult, rest: Pick<NewAnalysis, 'report' | 'check'> & Partial<NewAnalysis>): NewAnalysis => ({
    format: 1,
    id,
    method: req.method,
    symbols: req.symbols,
    asOf,
    createdAt,
    durationSec: Math.round((deps.now() - createdAt) / 1000),
    provider: req.provider,
    model: req.model,
    sheet,
    stop: answer.stop,
    tokens: { in: used.in, out: used.out },
    appVersion: deps.appVersion,
    ...(req.folderId && { folderId: req.folderId }),
    ...(req.asOf !== undefined && { replay: true as const }),
    ...rest
  })
  // One text in, its checked report out (every method but the rating).
  const single = (asOf: number, sheet: FactSheet, answer: ChatResult, allowed: readonly number[], rest: Partial<NewAnalysis> = {}, fetched: Fetched = NOT_FETCHED, table: string | null = null): NewAnalysis => {
    // Stray rating lines are no report text: checked, shown and stored without them.
    const raw = readRating(answer.text).text
    const checked = checkNumbers(raw, sheet.facts, sheet.lang, allowed, sheet.notes, foreignTexts(sheet), false, [], ownTexts(sheet))
    const notes = [...pastNote(req.asOf !== undefined || rest.replay === true), ...cutNote([answer], req.provider), ...fetched.notes, ...markNote(checked.untagged, checked.mismatched, checked.misquoted)]
    const check = { untagged: checked.untagged, mismatched: checked.mismatched, misquoted: checked.misquoted }
    const fu = fetched.followUp
    return done(asOf, sheet, answer, { report: compose([checked.text], notes, sheet, table), check, raw, ...(fu && { followUp: fu }), ...rest })
  }
  // Each symbol's events load at most once per run (risk and follow-up share them); a failed load may be tried again.
  const eventLoads = new Map<string, Promise<EventsResult>>()
  const events = (symbol: string): Promise<EventsResult> => {
    let p = eventLoads.get(symbol)
    if (!p) {
      eventLoads.set(symbol, (p = deps.events(symbol)))
      p.catch(() => eventLoads.delete(symbol))
    }
    return p
  }
  // The model may fetch a few more figures before it writes; any failure only ends that, with a note for the report.
  const askMore = async (sheet: FactSheet, loaded: Map<string, Daily>, report: Pick<FollowUpDeps, 'risks' | 'report'> = {}): Promise<Fetched> => {
    if (req.followUp === false) return NOT_FETCHED
    step('fetch')
    let r: FollowUpResult
    try {
      const can = await deps.canUseTools(req.provider, req.model, req.serverUrl)
      if (!can.ok) return { notes: [can.reason] }
      r = await followUp(sheet, loaded, {
        ask: (messages, timeoutMs) => deps.chatTools({ provider: req.provider, model: req.model, serverUrl: req.serverUrl, messages, maxTokens: FOLLOW_UP.maxTokens, tools: sheet.method === 'filing' ? [SECTION_TOOL] : TOOLS, timeoutMs }),
        daily: (symbol, at) => deps.daily(symbol, at),
        events,
        now: () => deps.now(),
        cancelled: () => deps.cancelled(),
        local: req.provider === 'ollama' || req.provider === 'lmstudio',
        ...report,
        // Rating and risk carry the index's facts (fillMarket); other methods have no index or no peer tool.
        ...(!isGap(bench) && { bench: bench.symbol })
      })
    } catch (e) {
      if (deps.cancelled() || (e as Error)?.message === t('Analyse abgebrochen')) throw new Error(t('Analyse abgebrochen'))
      // followUp turns errors of the model's answers into a note itself: what lands here is unexpected, and its text may name a local path.
      return { notes: [t('Nachholen abgebrochen: {reason}', { reason: FETCH_REASONS.failed() })] }
    }
    return { notes: r.stopped ? [r.stopped] : [], followUp: r }
  }
  // A 429 before (a lesson, the follow-up) pauses the provider in http(): the write waits it out instead of failing (step() sees a cancel).
  const fetchMore = async (...a: Parameters<typeof askMore>): Promise<Fetched> => {
    const r = await askMore(...a)
    await deps.waitForModel(req).catch(() => {})
    return r
  }

  if (req.method === 'thesis') {
    step('data')
    const saved = await deps.saved(req.symbols[0], req.sourceId!)
    // A rating has its counter-review already; a thesis review is not reviewed again; a watchlist holds no thesis.
    if (!saved?.raw || saved.method === 'rating' || saved.method === 'thesis' || saved.method === 'watchlist') throw new Error(t('Diese Analyse lässt sich nicht prüfen (zu alt oder nicht gefunden)'))
    const sheet = structuredClone(saved.sheet)
    // They stand in the instructions to the model; a sheet from a file may name anything there.
    sheet.symbols = saved.symbols.filter((s) => sheet.symbols.includes(s))
    const messages = counterMessages(sheet, saved.raw)
    const loaded = await deps.contextLength(req.provider, req.model, req.serverUrl).catch(() => null)
    if (!fitsContext(req.provider, loaded, req.localContext ?? LOCAL_CONTEXT.standard, messages)) throw new Error(t('Diese Analyse ist zu lang für das gewählte Modell'))
    step('write')
    const answer = await ask(messages)
    step('check')
    return single(saved.asOf, sheet, answer, ALLOWED[sheet.method], {
      symbols: saved.symbols,
      sourceId: req.sourceId,
      ...(saved.replay && { replay: true as const }),
      // Marked as about a phone's run, but made and paid for here: without `gotAt` and `device` it is none the phone sent.
      ...(saved.from && { from: saved.from })
    })
  }

  const asOf = req.asOf ?? Math.floor(createdAt / 1000)
  step('data')
  // Technical analysis, the scenarios, the balance-sheet check, the portrait and the quarterly review compare with nothing, similar companies with each other.
  const common = req.method === 'watchlist' ? commonBenchmark(req.symbols) : null
  const benchSymbol =
    req.method === 'technical' || req.method === 'scenarios' || req.method === 'balance' || req.method === 'profile' || req.method === 'peers' || req.method === 'quarter' || req.method === 'filing' ? null : common ? ('symbol' in common ? common.symbol : null) : benchmarkFor(req.symbols[0])
  const [values, bench] = await Promise.all([
    inGroups(req.symbols, req.method === 'watchlist' ? 4 : req.symbols.length, (s) => deps.daily(s, asOf)),
    benchSymbol ? deps.daily(benchSymbol, asOf) : Promise.resolve<Gap>({ what: t('Vergleichsindex'), reason: common && 'reason' in common ? common.reason : t('Kein Vergleichsindex für diesen Markt') })
  ])
  const first = values[0]
  const insiderOf = async (symbol: string): Promise<SecInsider | Gap | null> => {
    if (req.companyData === false || !secEligible(symbol)) return null
    try {
      return await deps.insider(symbol, asOf)
    } catch {
      return { what: t('Insider'), reason: t('Quelle hat nicht geantwortet') }
    }
  }
  const risk =
    (req.method === 'risk' || req.method === 'rating') && !isGap(first)
      ? // Coins have no insiders or filings: their events (exchange flows) are not used.
        await Promise.all([isCrypto(first.symbol) ? NO_EVENTS : events(first.symbol).catch(() => null), ratesOf(first, asOf, deps), insiderOf(first.symbol)])
      : null
  const eventsOf = (d: Daily): Events =>
    withInsider(
      risk![0]
        ? eventsAsOf(risk![0], asOf, Math.floor(deps.now() / 1000), d.timeZone)
        : { deals: [], filings: [], news: [], gaps: [{ what: t('Events'), reason: t('Quelle hat nicht geantwortet') }], missing: ['insider', 'filings', 'news'], source: GERMAN.test(d.symbol) ? 'BaFin' : undefined },
      risk![2]
    )

  if (req.method === 'rating') {
    const kind = req.book ?? 'live'
    const book = deps.book(kind)
    const symbol = req.symbols[0]

    step('settle')
    try {
      // The value and its index are loaded already; the book is not allowed to stop the analysis.
      const loaded = new Map<string, Daily | Gap>([[symbol, first], ...(benchSymbol ? [[benchSymbol, bench] as const] : [])])
      await settleDue(book, await book.due(symbol), (s) => loaded.get(s) ? Promise.resolve(loaded.get(s)!) : deps.daily(s, asOf), asOf, deps.cancelled)
    } catch {
      // Settled again next run.
    }

    step('lessons')
    // Without the value's prices the run fails below: no lesson is asked for it.
    if (!isGap(first) && !req.asOf) {
      try {
        const data = await book.read(symbol)
        const todo = data.entries.filter((e) => e.basis.version === BOOK_VERSION && !isLate(e) && !data.lessons[e.id]).flatMap((e) => {
          const h = lessonHorizon(e, data)
          const s = h && data.settled.find((x) => x.id === e.id && x.h === h)
          return s ? [{ e, s }] : []
        })
        let asked = 0
        for (const { e, s } of todo) {
          if (asked >= LESSONS_PER_RUN) break
          if (deps.mine && !(await deps.mine(kind, e.id))) continue
          // The next step ends the run; no further paid request before it.
          if (deps.cancelled()) break
          if (!(await deps.lessonTries.take(e.id))) continue
          asked++
          try {
            const a = await ask(lessonMessages(e, s, lang))
            const text = acceptLesson(a.text, lang)
            if (text) await book.addLesson(s.id, text, req.model, deps.now())
          } catch (err) {
            // A missing lesson is asked again next run, while it has tries left.
            if (costOf(err) === 'none') await deps.lessonTries.giveBack(e.id)
          }
        }
      } catch {
        // Same: the book never costs the analysis.
      }
    }

    step('compute')
    if (isGap(first)) throw new Error(`${first.what}: ${first.reason}`)
    const [, rates] = risk!
    const ev = eventsOf(first)
    const sheet = newSheet('rating', [symbol], asOf, lang)
    fillTechnical(sheet, first)
    fillRisk(sheet, first, bench, rates, ev, asOf, { twoYears: true })
    addTermNotes(sheet)
    const ownFacts = sheet.facts.length
    // The setting of the value goes before the company blocks, which only take what still fits.
    const hasRates = fillRates(sheet, rates)
    fillMarket(sheet, bench)
    const setting = sheet.facts.length - ownFacts
    const forecast = await addScenarios(sheet, first, req, deps)
    // The server is asked its context once: for the company blocks and for the revision.
    let context: Promise<number | null> | undefined
    const contextLength: RunDeps['contextLength'] = (...a) => (context ??= deps.contextLength(...a).catch(() => null))
    const company = await addCompany(sheet, first, bench, req, { ...deps, contextLength })
    // Rates, the index and lessons alone are no basis for a rating: it needs price or company facts.
    if (sheet.facts.length === setting) throw new Error(sheet.gaps.map((g) => `${g.what}: ${g.reason}`).join('; '))
    // Before the lessons: they must not steer the choice of tools.
    const fetched = await fetchMore(sheet, new Map([[symbol, first], ...(isGap(bench) ? [] : [[bench.symbol, bench] as const])]))
    const fu = fetched.followUp
    // Replay reads the live book's lessons settled before the cut-off, never its own.
    try {
      fillLessons(sheet, visibleLessons(await (req.asOf ? deps.book('live') : book).read(symbol), symbol, asOf))
    } catch {
      // Same: the book never costs the analysis.
    }
    dedupeNotes(sheet, req.asOf !== undefined)

    step('write')
    const a1 = await ask(writeMessages(sheet))
    const r1 = readRating(a1.text)

    step('counter')
    let a2: ChatResult | null = null
    let failed: string | undefined
    try {
      // The counter sees the draft's rating lines, so it can keep or change that rating.
      a2 = await ask(counterMessages(sheet, a1.text))
      if (!a2.text.trim() && (a2.stop === 'refusal' || a2.stop === 'length')) {
        failed = a2.stop === 'refusal' ? t('Das Modell hat die Anfrage abgelehnt') : t('Das Modell hat die Längengrenze erreicht, bevor es Text geschrieben hat')
        a2 = null
      }
    } catch (e) {
      // Never empty: an empty `failed` would let the simple part claim the second round agreed.
      failed = (e instanceof Error && e.message) || t('unbekannt')
    }
    const r2 = a2 && readRating(a2.text)

    // The final report: only after a counter-review with its line, and only when all of it fits the model (never cut).
    let a3: ChatResult | null = null
    let reviseNote: string | undefined
    if (a2 && r2?.line) {
      const messages = reviseMessages(sheet, a1.text, a2.text)
      const local = req.provider === 'ollama' || req.provider === 'lmstudio'
      const loaded = local ? await contextLength(req.provider, req.model, req.serverUrl) : null
      if (!fitsContext(req.provider, loaded, req.localContext ?? LOCAL_CONTEXT.standard, messages)) reviseNote = t('Überarbeitung übersprungen: passt nicht zum Kontext des Modells')
      else {
        step('revise')
        try {
          const retry = runsLocally(req.provider, req.model)
          // A local model may think until its limit and leave no or half a report (Qwen, 21.12.): one second try with less thinking, it costs only time there.
          a3 = await ask(messages).catch((e) => {
            if (retry && e instanceof Error && e.message === t('Das Modell hat die Längengrenze erreicht, bevor es Text geschrieben hat')) return null
            throw e
          })
          if (retry && !deps.cancelled() && (!a3 || (a3.stop === 'length' && !readRating(a3.text).line)))
            a3 = await ask(messages, 'low').catch((e) => {
              throw new Error(t('Längengrenze des Modells erreicht; zweiter Versuch: {reason}', { reason: (e instanceof Error && e.message) || t('unbekannt') }))
            })
        } catch (e) {
          reviseNote = t('Überarbeitung fehlgeschlagen: {reason}', { reason: (e instanceof Error && e.message) || t('unbekannt') })
        }
      }
    }
    const r3raw = a3 && readRating(a3.text)
    // A second try that failed has already named its cause.
    if (a3 && !r3raw?.line) reviseNote ??= t('Überarbeitung fehlgeschlagen: {reason}', { reason: a3.stop === 'length' ? t('Längengrenze des Modells erreicht') : t('keine gültige Bewertungszeile') })
    const r3 = r3raw?.line ? r3raw : null

    step('check')
    // The counter-review may quote the draft (cleaned of ids and bold, as the quote side is); the draft may never prove its own quotes.
    // Only a sheet with foreign text checks quotes at all (Festlegung 5).
    const check = (text: string, fromCounter = false) =>
      checkNumbers(text, sheet.facts, lang, ALLOWED.rating, sheet.notes, fromCounter && foreignTexts(sheet).length > 0 ? [...foreignTexts(sheet), r1.text.replace(/\s*\[\d+(?:\s*[,-]\s*\d+)*\]/g, '').replace(/\*\*|__/g, '')] : foreignTexts(sheet), true, ALLOWED_WITH_UNIT.rating, ownTexts(sheet))
    const c1 = check(r1.text)
    const c2 = r2 && check(r2.text, true)
    // The final report quotes only the sheet's foreign text, never the draft or the counter-review.
    const c3 = r3 && check(r3.text)
    const final = r3?.line ?? r2?.line ?? r1.line
    // A counter answer without a rating line is no second rating: the simple part must say so.
    const noLine = r2 && !r2.line && r1.line ? t('Gegenprüfung ohne gültige Bewertungszeile – Bewertung aus dem ersten Bericht') : undefined
    const dir = (x: { rating: Rating } | null | undefined) => x && directionOf(x.rating)
    const turned = !!r3 && dir(r3.line) !== dir(r1.line) && dir(r3.line) !== dir(r2?.line)
    // The report shows the final text alone, or the draft with the counter-review: its marks are the ones counted.
    const shown = c3 ? [c3] : [c1, ...(c2 ? [c2] : [])]
    const notes = [
      ...pastNote(req.asOf !== undefined),
      ...cutNote(r3 ? [a3!] : a2 ? [a1, a2] : [a1], req.provider),
      ...fetched.notes,
      ...markNote(sum(shown, 'untagged'), sum(shown, 'mismatched'), sum(shown, 'misquoted')),
      ...(failed ? [t('Gegenprüfung fehlgeschlagen: {reason}', { reason: failed })] : []),
      ...(noLine ? [noLine] : []),
      ...(reviseNote ? [reviseNote] : []),
      ...(turned ? [t('Endbericht weicht in der Richtung von Entwurf und Gegenprüfung ab')] : []),
      ...(final ? [] : [t('Keine gültige Bewertung erkannt – kein Eintrag im Entscheidungs-Buch')]),
      ...(company.note ? [company.note] : [])
    ]
    let bookEntry = false
    // Cut before the check, so a mark is never cut in half; the marks may add a little (book.ts allows 440).
    // After a revision, an earlier text gives the reason only when it argues for the final direction.
    const sameWay = (l: { rating: Rating } | null | undefined) => !!final && !!l && directionOf(l.rating) === directionOf(final.rating)
    const fallback = r3
      ? (weighing(r3.text, lang) ?? (sameWay(r2?.line) ? weighing(r2!.text, lang) : null) ?? (sameWay(r1.line) ? (r1.line!.reason ?? weighing(r1.text, lang)) : null))
      : (weighing(r2?.text ?? '', lang) ?? weighing(r1.text, lang))
    const reasonCheck = final && check((final.reason ?? fallback ?? '').slice(0, 400))
    const reason = reasonCheck && reasonCheck.text.slice(0, 440)
    // The draft's risk only fits a counter-review that kept its direction.
    const riskText = final && (final.risk ?? (r1.line && directionOf(r1.line.rating) === directionOf(final.rating) ? r1.line.risk : null))
    const riskCheck = riskText ? check(riskText.slice(0, 400)) : null
    const riskLine = riskCheck && riskCheck.text.slice(0, 440)
    // The saved rating feeds the simple part: its reason only from the reason line (the book keeps the weighing).
    const lineReason = final?.reason ? reasonCheck : null
    if (final) {
      const parts = [
        ...(ownFacts ? ['candles'] : []),
        ...(isGap(bench) ? [] : ['benchmark']),
        ...((ev.missing?.length ?? 0) < 3 ? ['events'] : []),
        ...(hasRates ? ['rates'] : []),
        ...(forecast ? ['forecast'] : []),
        ...(fu?.added ? ['followUp'] : []),
        ...company.parts,
        // Only beside company data: alone it would open a group of its own in the book (basisKey).
        ...(ev.insider && company.parts.includes('fundamentals') ? ['sec-insider'] : [])
      ]
      const entry: BookEntry = {
        id,
        book: kind,
        symbol,
        asOf,
        decidedAt: createdAt,
        baseTime: first.candles.at(-1)?.time ?? asOf,
        timeZone: first.timeZone ?? 'UTC',
        rating: final.rating,
        draft: r1.line?.rating ?? null,
        horizon: final.horizon,
        reason: reason!,
        provider: req.provider,
        model: req.model,
        source: first.source,
        // The book only takes an index together with its source.
        bench: isGap(bench) ? null : bench.symbol,
        benchSource: isGap(bench) ? null : bench.source,
        basis: { methods: ['technical', 'risk', 'scenarios'], parts, version: BOOK_VERSION },
        appVersion: deps.appVersion
      }
      bookEntry = await book.add(entry).catch(() => false)
      if (!bookEntry) notes.push(t('Kein Eintrag im Entscheidungs-Buch (Speichern fehlgeschlagen)'))
    }
    // The main text: the final report, else the draft (its counter-review is counted in `counter`).
    const main = c3 ?? c1
    return done(asOf, sheet, r3 ? a3! : a1, {
      report: compose(c3 ? [c3.text] : c2 ? [c1.text, `## ${t('Gegenprüfung')}`, c2.text] : [c1.text], notes, sheet, company.table),
      // The reason and risk lines are not in the report text, so their marks are counted here.
      check: {
        untagged: main.untagged + (lineReason?.untagged ?? 0) + (riskCheck?.untagged ?? 0),
        mismatched: main.mismatched + (lineReason?.mismatched ?? 0) + (riskCheck?.mismatched ?? 0),
        misquoted: main.misquoted + (lineReason?.misquoted ?? 0) + (riskCheck?.misquoted ?? 0)
      },
      raw: r1.text,
      ...(c3 && c2 && { draftReport: c1.text, counterReport: c2.text, draftCheck: { untagged: c1.untagged, mismatched: c1.mismatched, misquoted: c1.misquoted } }),
      ...(turned && { turned: true as const }),
      ...(final && {
        rating: { final: final.rating, draft: r1.line?.rating ?? null, ...(r3 && { counter: r2?.line?.rating ?? null }), horizon: final.horizon, reason: (lineReason && reason) || null, risk: riskLine },
        ratingVersion: BOOK_VERSION
      }),
      book: kind,
      bookEntry,
      counter: { untagged: c2?.untagged ?? 0, mismatched: c2?.mismatched ?? 0, ...((failed ?? noLine) && { failed: failed ?? noLine }) },
      ...(fu && { followUp: fu })
    })
  }

  step('compute')
  let sheet: FactSheet
  let table: string | null = null
  let report: Pick<FollowUpDeps, 'risks' | 'report'> | null = null
  if (req.method === 'compare') sheet = compareSheet(values, bench, asOf, lang)
  else if (req.method === 'watchlist') sheet = watchlistSheet(values, bench, asOf, lang)
  else if (isGap(first)) throw new Error(`${first.what}: ${first.reason}`)
  else if (req.method === 'technical') sheet = technicalSheet(first, asOf, lang)
  else if (req.method === 'scenarios') {
    sheet = newSheet('scenarios', req.symbols, asOf, lang)
    await addScenarios(sheet, first, req, deps)
  } else if (req.method === 'filing') {
    // No company block: the risks need neither figures nor a market cap.
    sheet = newSheet('filing', req.symbols, asOf, lang)
    const r = await risksOf(first.symbol, asOf, deps)
    fillFiling(sheet, r, {})
    if (!isGap(r)) report = { risks: r.now.items.filter((x) => !groupTitle(x.head)), report: { source: t('SEC ({form} vom {filed})', { form: r.now.form, filed: r.now.filed }), date: r.now.filed } }
  } else if (sec) {
    sheet = newSheet(req.method, req.symbols, asOf, lang)
    const c = await companyBlock(sheet, req, first, bench, asOf, deps)
    const capFacts = sheet.facts.length
    if (!isGap(c.f)) {
      if (req.method === 'balance') fillBalance(sheet, c.f, c.cap, false, c.adr)
      else if (req.method === 'quarter') fillQuarter(sheet, c.f, c.q!, { reasons: await reasonsOf(first.symbol, c.q!, asOf, deps) })
      else if (req.method === 'profile') fillProfile(sheet, c.f, { adr: c.adr, splitSince: await splitSince(filedOf(c.f, 'dividendPerShare'), c.adr, first, req, deps) })
      else if (req.method === 'peers') {
        const set = await findPeers({ symbol: first.symbol, f: c.f }, asOf, deps, { prices: true, replay: req.asOf !== undefined, manual: req.peers })
        if (isGap(set)) sheet.gaps.push(set)
        else {
          fillPeers(sheet, c.f, figuresOf(c.f, c.cap, first), first, set, { adr: c.adr, replay: req.asOf !== undefined, short: false })
          const name = nameNote(c.name, c.master, asOf, req.asOf !== undefined)
          if (name) sheet.notes.unshift(name)
          // The user chose these firms: one that fell out is missing data, not a detail of the search.
          if (set.edited) sheet.gaps.push(...set.dropped.map((x) => ({ what: x.symbol, reason: x.reason })))
          table = peerTable(set)
        }
      }
      else fillImplied(sheet, c.f, c, req.asOf !== undefined, false)
    }
    // The market cap alone is no basis for a report: the run ends below with the gaps.
    if (sheet.facts.length === capFacts) sheet.facts.length = 0
    if (req.method === 'profile' && sheet.facts.length) {
      fillMaster(sheet, c.name, c.master, asOf, { replay: req.asOf !== undefined })
      const about = await descriptionOf(first.symbol, req, deps)
      if (typeof about === 'string') fillAbout(sheet, about, asOfDay(asOf, NY), false)
      else sheet.gaps.push(about)
    }
  } else sheet = riskSheet(first, bench, risk![1], eventsOf(first), asOf, lang)
  dedupeNotes(sheet, req.asOf !== undefined)
  if (!sheet.facts.length) throw new Error(sheet.gaps.map((g) => `${g.what}: ${g.reason}`).join('; '))
  // Scenarios and the watchlist have no tool that fits them; the risks have only filing_section.
  const fetched =
    req.method === 'technical' || req.method === 'risk' || req.method === 'compare' || report
      ? await fetchMore(sheet, new Map(values.flatMap((v) => (isGap(v) ? [] : [[v.symbol, v] as const]))), report ?? {})
      : NOT_FETCHED

  step('write')
  const answer = await ask(writeMessages(sheet))

  step('check')
  return single(asOf, sheet, answer, ALLOWED[req.method], {}, fetched, table)
}

const NY = 'America/New_York'

/** No error text: the sheet may go to a cloud model, and an error can name a local path. */
const risksOf = (symbol: string, asOf: number, deps: RunDeps): Promise<SecRisks | Gap> =>
  deps.risks(symbol, asOf).catch(() => ({ what: t('Risiken im Jahresbericht'), reason: t('Quelle hat nicht geantwortet') }))

/** The MD&A reasons of the quarterly review's own report; none without a quarter. */
const reasonsOf = (symbol: string, q: Quarter | Gap, asOf: number, deps: RunDeps): Promise<string[] | Gap | undefined> =>
  isGap(q) ? Promise.resolve(undefined)
    // The MD&A of a 10-K or 20-F is about the year, not the quarter.
    : /^(10-K|20-F)$/.test(q.form) ? Promise.resolve({ what: t('Begründungen aus dem Lagebericht'), reason: t('nur aus Quartalsberichten') })
    : deps.reasons(symbol, q.accn, asOf).catch(() => ({ what: t('Begründungen aus dem Lagebericht'), reason: t('Quelle hat nicht geantwortet') }))

/** The description for the sheet; a replay does not ask, the text is today's. */
async function descriptionOf(symbol: string, req: RunRequest, deps: RunDeps): Promise<string | Gap> {
  const what = t('Firmenbeschreibung')
  if (req.asOf !== undefined) return { what, reason: t('Bei vergangenem Stichtag weggelassen: der Text ist der heutige') }
  // No error text: the sheet may go to a cloud model, and an error can name a local path.
  return deps.description(symbol).catch(() => ({ what, reason: t('Quelle hat nicht geantwortet') }))
}

/** The filing day of the report that holds a figure of the last fiscal year. */
const filedOf = (f: Fundamentals, c: 'dividendPerShare' | 'epsDiluted'): string | undefined => atYear(f, c, f.yearEnds.at(-1) ?? '')?.filed

/**
 * Whether a split came after the report of that day, which holds a figure per share. The market cap's factor cannot tell:
 * it only counts from the cover of the newest (quarterly) report. Splits after the cut-off of a replay stay out.
 */
async function splitSince(filed: string | undefined, adr: boolean, first: Daily, req: RunRequest, deps: RunDeps): Promise<boolean> {
  if (!filed || adr) return false
  const after = (day: string) => deps.splitFactor(first.symbol, day, first.source, first.timeZone).catch(() => null)
  const [all, later] = await Promise.all([after(filed), req.asOf === undefined ? 1 : after(asOfDay(req.asOf, NY))])
  // Alpaca's factor comes from prices rounded to the cent, so two days can differ by a trace without a split.
  return typeof all === 'number' && typeof later === 'number' && Math.abs(all / later - 1) > 0.01
}

/**
 * The company block of the balance-sheet check, the valuation, the portrait, the similar companies and the rating: SEC
 * figures at the cut-off, the market cap (a fact, or a gap), the beta against the index and, for the valuation and the
 * rating, the 10-year rate (never for an ADR). When the figures are missing, too old or of a kind not read here, `f` is that
 * gap (also on the sheet). `q` is the quarterly review (method quarter and the rating only, else null); for the quarterly
 * review the block ends right after the SEC figures (no market cap, beta or rate). `name` is today's: only nameNote may
 * put a name on a sheet.
 */
export async function companyBlock(
  s: FactSheet,
  req: RunRequest,
  first: Daily,
  bench: Daily | Gap,
  asOf: number,
  deps: RunDeps
): Promise<{ f: Fundamentals | Gap; cap: MarketCap | Gap; beta: ReturnType<typeof weeklyBeta>; rate: { pct: number; date: string } | Gap | null; q: Quarter | Gap | null; adr: boolean; name: string; master?: SecMaster }> {
  const what = t('Firmendaten')
  // No error text: the sheet may go to a cloud model, and an error can name a local path.
  const silent = (w: string) => (): Gap => ({ what: w, reason: t('Quelle hat nicht geantwortet') })
  const c = await deps.company(first.symbol).catch(silent(what))
  let f: Fundamentals | Gap = isGap(c) ? c : normalize(c, asOf)
  // The company facts can lag the submissions (TSMC): an annual report known at the cut-off but newer than the figures
  // is named, so old figures never pass unnoticed.
  const newer = !isGap(c) && !isGap(f) && f.lastAnnual ? newerReport(c.annualFilings, f.lastAnnual.filed, asOf) : null
  if (!isGap(f) && f.lastAnnual && tooOld(f, asOf))
    f = {
      what,
      reason: newer
        ? t('Firmendaten zu alt: der neueste Jahresbericht vom {date} ist in den SEC-Daten noch nicht enthalten', { date: newer })
        : t('Firmendaten zu alt (letzter Jahresbericht vom {date})', { date: f.lastAnnual.filed })
    }
  if (isGap(f)) {
    s.gaps.push(f)
    return { f, cap: f, beta: f, rate: f, q: f, adr: false, name: '' }
  }
  // The same cut-off as normalize: quarterOf does not check it.
  const q = req.method === 'quarter' || req.method === 'rating' ? quarterOf(c as SecCompany, f, asOf) : null
  if (newer) s.notes.push(t('Der neueste Jahresbericht vom {date} ist in den SEC-Daten noch nicht enthalten; die Zahlen stammen aus dem Bericht davor.', { date: newer }))
  const who = { name: f.name, ...(!isGap(c) && c.master && { master: c.master }) }
  // Found through an ISIN: a wrong mapping shows only by the name.
  const mapped = !isGap(c) && c.isin ? nameNote(who.name, who.master, asOf, req.asOf !== undefined) : null
  if (mapped) s.notes.push(mapped)
  const adr = isAdr(first.symbol, f, !isGap(c) && c.receipt === true)
  if (req.method === 'quarter') {
    // Not on the sheet: the quarterly review needs no market cap, beta or rate.
    const no: Gap = { what: t('Börsenwert'), reason: t('für den Quartals-Rückblick nicht gebraucht') }
    return { f, cap: no, beta: no, rate: no, q, adr, ...who }
  }
  // Banks and insurers: balance-sheet check and valuation give their own gap; only the portrait and the similar companies use a market cap.
  if (isFinance(f.sic) && req.method !== 'profile' && req.method !== 'peers') {
    const no: Gap = { what: t('Börsenwert'), reason: t('nicht sinnvoll bei Finanzfirmen') }
    return { f, cap: no, beta: no, rate: no, q, adr, ...who }
  }
  const [cap, rate] = await Promise.all([
    capOf(first, f, adr, asOf, deps),
    // An ADR has no cap to discount: the rate is not asked.
    (req.method !== 'valuation' && req.method !== 'rating') || adr ? null : deps.tenYear(asOf, f.currency).catch(silent(t('Zins 10 Jahre')))
  ])
  if (isGap(cap)) {
    // For the similar companies an ADR's reason stands with the figures that fillPeers leaves out.
    if (!adr || req.method !== 'peers') s.gaps.push(cap)
  }
  // Only the balance-sheet check and the portrait show it: "what the price implies" has no value in money (spec), nor has the rating.
  else if (req.method === 'balance' || req.method === 'profile') {
    // In billions: "3.120 Mrd. USD [1]" is what a model writes, and the number check can compare it.
    addFact(s, { label: t('Börsenwert (Mrd. {currency})', { currency: cap.currency }), value: cap.value / 1e9, unit: 'ratio', source: t('Schlusskurs mal Aktienzahl (SEC)'), date: cap.date })
  }
  // The valuation says it itself, also in the rating.
  if (!isGap(cap) && cap.approx && f.latest.shares?.meaning && req.method !== 'valuation' && req.method !== 'rating')
    limitNote(s, t('{label}: ersatzweise: {meaning}', { label: t('Börsenwert'), meaning: t(f.latest.shares.meaning) }))
  // The rate is a fact only on a sheet of its own; the rating and the similar companies name the conversion in words.
  if (!isGap(cap) && cap.fx) {
    if (req.method !== 'rating' && req.method !== 'peers')
      addFact(s, { label: t('Wechselkurs {from} in {to} (EZB)', { from: cap.fx.from, to: cap.currency }), value: cap.fx.rate, unit: 'ratio', source: t('EZB'), date: cap.fx.date, digits: 4 })
    else s.notes.push(t('Börsenwert mit EZB-Kurs in {to} umgerechnet', { to: cap.currency }))
  }
  const beta = isGap(bench) ? { what: t('Beta'), reason: bench.reason } : weeklyBeta(first, bench, asOf)
  return { f, cap, beta, rate, q, adr, ...who }
}

/** The filing day of the newest original annual report (no /A: an amendment may carry no figures) known at the cut-off when it is newer than `shown`; junk entries are skipped. */
function newerReport(list: unknown, shown: string, asOf: number): string | null {
  if (!Array.isArray(list)) return null
  const days = list.flatMap((x) => {
    const r = x as { form?: unknown; filed?: unknown } | null
    return typeof r?.form === 'string' && /^(10-K|20-F|40-F)$/.test(r.form) && typeof r.filed === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.filed) && knownAt(r.filed, asOf) && r.filed > shown ? [r.filed] : []
  })
  return days.sort().at(-1) ?? null
}

/** An ADR's "what the price implies" is the gap of its market cap: no rate was asked for it. */
function fillImplied(s: FactSheet, f: Fundamentals, c: Awaited<ReturnType<typeof companyBlock>>, replay: boolean, short: boolean): void {
  if (c.adr && isGap(c.cap)) s.gaps.push({ what: t('Was der Kurs unterstellt'), reason: c.cap.reason })
  else fillValuation(s, f, c.cap, c.beta, c.rate!, replay, short)
}

/**
 * The rating's company data in short form (US and home listings): the blocks in a fixed order, each only while the whole sheet
 * still fits the model. Returns the book parts they brought (`fundamentals` once any block brought a fact) and a note for
 * the report (never for the sheet) when a block was cut, with the context used and the one needed, or when a local server
 * did not report its context; `table` is the list of the compared firms for the report.
 */
async function addCompany(s: FactSheet, first: Daily, bench: Daily | Gap, req: RunRequest, deps: RunDeps): Promise<{ parts: string[]; note: string | null; table: string | null }> {
  const none = { parts: [], note: null, table: null }
  if (req.companyData === false || !secEligible(first.symbol)) return none
  const notes = s.notes.length
  const c = await companyBlock(s, req, first, bench, s.asOf, deps)
  const blockNotes = s.notes.length - notes
  // The gap of the whole company data is on the sheet already.
  if (isGap(c.f)) return none
  const f = c.f
  const local = req.provider === 'ollama' || req.provider === 'lmstudio'
  const loaded = local ? await deps.contextLength(req.provider, req.model, req.serverUrl).catch(() => null) : null
  const context = loaded ?? req.localContext ?? LOCAL_CONTEXT.standard
  // All three prompts are measured: write, counter-review and revision each send the whole sheet; draft and counter-review are in the reserve.
  // Both with the rules they get once the blocks and the description are in.
  const full: FactSheet = { ...s, about: { text: '', source: '', date: '' } }
  const guide = Math.max(...[writeMessages(full, true), counterMessages(full, '', true, true), reviseMessages(full, '', '', true)].map((m) => estimateTokens(m[0].content)))
  const budget = deps.tokenBudget ?? contextBudget(req.provider, loaded, context, guide)
  // KandleOS never raises the context itself (memory, speed): the user is told where to.
  const reason = local ? t('gekürzt, damit es zum Modell passt – in LM Studio/Ollama beim Laden eine größere Kontextlänge wählen') : t('gekürzt, damit es zum Modell passt')
  let reasons: string[] | Gap | undefined
  let risks: SecRisks | Gap | undefined
  // companyBlock leaves a finance firm without a market cap; its P/E and its places need one (asked once).
  let financeCap: Promise<MarketCap | Gap> | undefined
  const capFor = (): Promise<MarketCap | Gap> => (isFinance(f.sic) ? (financeCap ??= capOf(first, f, c.adr, s.asOf, deps)) : Promise.resolve(c.cap))
  let figuresCap: MarketCap | Gap = c.cap
  const quarterFiled = c.q && !isGap(c.q) && c.q.values.epsDiluted ? c.q.filed : undefined
  const splits = { year: false, quarter: false }
  // [part, gap name, fill, load]: load fetches what fill needs, only while the sheet still has room.
  const blocks: [string, string, (x: FactSheet) => void, (() => Promise<void>)?][] = [
    ['sec-balance', t('Bilanz-Check'), (x) => { fillBalanceShort(x, f, c.cap, c.adr); addTermNotes(x) }],
    ['sec-valuation', t('Was der Kurs unterstellt'), (x) => fillImplied(x, f, c, req.asOf !== undefined, true)],
    ['sec-figures', t('Kennzahlen'), (x) => fillKeyFigures(x, f, figuresCap, first, { adr: c.adr, split: splits.year }), async () => {
      ;[figuresCap, splits.year] = await Promise.all([capFor(), splitSince(filedOf(f, 'epsDiluted'), c.adr, first, req, deps)])
    }],
    ['sec-profile', t('Kurzporträt'), (x) => {
      fillProfile(x, f, { adr: c.adr, splitSince: false, short: true })
      fillMaster(x, c.name, c.master, s.asOf, { replay: req.asOf !== undefined, short: true })
    }],
    ['sec-quarter', t('Quartals-Rückblick'), (x) => fillQuarter(x, f, c.q!, { short: true, reasons, split: splits.quarter }), async () => {
      ;[reasons, splits.quarter] = await Promise.all([reasonsOf(first.symbol, c.q!, s.asOf, deps), splitSince(quarterFiled, c.adr, first, req, deps)])
    }],
    ['sec-filing', t('Risiken im Jahresbericht'), (x) => fillFiling(x, risks!, { short: true, own: c.name }), async () => void (risks = await risksOf(first.symbol, s.asOf, deps))]
  ]
  const parts: string[] = []
  let fits = true
  for (const [part, what, fill, load] of blocks) {
    const before = s.facts.length
    // The risks bring only excerpts in the rating, no facts.
    const readBefore = s.reading?.length ?? 0
    // A block that did not fit ends the order: a later one never comes in before it.
    if (fits) {
      await load?.()
      fits = addIfFits(s, budget, fill, what, reason)
    }
    else s.gaps.push({ what, reason })
    // The key figures belong to the fundamentals part of the book: no part of their own.
    if ((s.facts.length > before || (s.reading?.length ?? 0) > readBefore) && part !== 'sec-figures') parts.push(part)
  }
  const similar = t('Ähnliche Firmen')
  let table: string | null = null
  // Asked only while there is room: the search takes seconds and many requests.
  if (!fits) s.gaps.push({ what: similar, reason })
  else {
    const set = await findPeers({ symbol: first.symbol, f }, s.asOf, deps, { prices: true, replay: req.asOf !== undefined, needWide: true, limitMs: deps.peerLimitMs }).catch((e): Gap => {
      if (deps.cancelled() || (e as Error)?.message === t('Analyse abgebrochen')) throw new Error(t('Analyse abgebrochen'))
      return { what: similar, reason: t('Quelle hat nicht geantwortet') }
    })
    if (isGap(set)) s.gaps.push(set)
    else {
      const cap = await capFor()
      const before = s.facts.length
      fits = addIfFits(s, budget, (x) => fillPeers(x, f, figuresOf(f, cap, first), first, set, { adr: c.adr, replay: req.asOf !== undefined, short: true }), similar, reason)
      if (s.facts.length > before) {
        parts.push('sec-peers')
        table = peerTable(set)
      }
    }
  }
  // The description comes last and only next to figures; without any at the source it is not even a gap.
  if (parts.length || !fits) {
    const what = t('Firmenbeschreibung')
    const about = fits || req.asOf !== undefined ? await descriptionOf(first.symbol, req, deps) : { what, reason }
    if (typeof about === 'string') fits = addIfFits(s, budget, (x) => fillAbout(x, about, asOfDay(s.asOf, NY), true), what, reason)
    else s.gaps.push(about)
    if (s.about) parts.push('description')
  }
  const n = fixed(context, 0)
  // Unreported, the setting is only assumed: a model loaded with less would cut the input silently (spec §7).
  const unknown = local && loaded === null
  const smaller = t('Ist das Modell mit weniger Kontext geladen, kann der Server die Eingabe kürzen, ohne es zu melden.')
  const note = fits
    ? unknown ? `${t('Der Server meldet die Kontextlänge nicht: angenommen sind {n} Token aus den KI-Einstellungen.', { n })} ${smaller}` : null
    : !local
      ? t('Firmendaten gekürzt, damit sie zum Modell passen.')
      : [
          loaded !== null
            ? t('Firmendaten gekürzt: Das Modell ist mit {n} Token Kontext geladen.', { n })
            : t('Firmendaten gekürzt: Der Server meldet die Kontextlänge nicht, eingestellt sind {n} Token.', { n }),
          // At or above the standard and still cut: no figure that would be no help.
          context < LOCAL_CONTEXT.standard
            ? t('Für alle Blöcke in LM Studio/Ollama beim Laden mindestens {m} wählen.', { m: fixed(LOCAL_CONTEXT.standard, 0) })
            : t('Für alle Blöcke in LM Studio/Ollama beim Laden eine größere Kontextlänge wählen.'),
          ...(unknown ? [t('Danach die Kontextlänge in den KI-Einstellungen anpassen.'), smaller] : [])
        ].join(' ')
  // The block's notes (conversion, newer report) speak of figures: without any on the sheet they go.
  if (!parts.length) s.notes.splice(notes, blockNotes)
  return { parts: parts.length ? ['fundamentals', ...parts] : [], note, table }
}

/** Fills the price scenarios; true when they came. The model is never downloaded by an analysis. */
async function addScenarios(s: FactSheet, d: Daily, req: RunRequest, deps: RunDeps): Promise<boolean> {
  if (!(await deps.modelReady().catch(() => false))) {
    s.gaps.push({ what: t('Kurs-Szenarien'), reason: deps.noModelReason ?? t('Prognosemodell noch nicht geladen – einmal eine Prognose im Chart starten') })
    return false
  }
  const plan = scenarioPlan(d, s.asOf)
  if (isGap(plan)) {
    s.gaps.push(plan)
    return false
  }
  const [facts, notes, gaps] = [s.facts.length, s.notes.length, s.gaps.length]
  try {
    const out = await deps.forecast(plan.series, plan.groups)
    // The archive's hit rates contain later settlements: a past cut-off gets none.
    const record = req.asOf ? null : await deps.record(plan.key).catch(() => null)
    fillScenarios(s, d, plan, out, { calibrate: req.calibrate ?? false, record })
    return true
  } catch {
    // Malformed output can throw inside fillScenarios after its first facts: none of them may stay.
    s.facts.length = facts
    s.notes.length = notes
    s.gaps.length = gaps
    // No error text: the sheet may go to a cloud model, and an error can name a local path.
    s.gaps.push({ what: t('Kurs-Szenarien'), reason: t('Prognose fehlgeschlagen') })
    return false
  }
}

/** The first paragraph under the weighing heading of a counter-review, as the book's reason when no reason line came. */
function weighing(text: string, lang: 'de' | 'en'): string | null {
  const lines = text.split(/\r?\n/)
  const i = lines.findIndex((l) => l.replace(/[#*_:]/g, '').trim().toLowerCase() === WEIGHING[lang].toLowerCase())
  if (i < 0) return null
  const para: string[] = []
  for (const l of lines.slice(i + 1)) {
    if (!l.trim()) {
      if (para.length) break
    } else if (l.trim().startsWith('#')) break
    else para.push(l.trim())
  }
  return para.join(' ') || null
}

const pastNote = (replay: boolean): string[] => (replay ? [t('Das Modell kann spätere Ereignisse kennen.')] : [])
const sum = (checks: { untagged: number; mismatched: number; misquoted: number }[], k: 'untagged' | 'mismatched' | 'misquoted'): number => checks.reduce((n, c) => n + c[k], 0)
const cutNote = (answers: ChatResult[], provider: ProviderId): string[] => {
  if (answers.some((a) => a.stop === 'length')) return [t('Bericht abgeschnitten (Längengrenze des Modells)')]
  // shortcut: local servers may name no reason at all ('other' too), so their early ends stay unnamed; tell the two apart in readChat if that matters.
  return provider !== 'ollama' && provider !== 'lmstudio' && answers.some((a) => a.stop === 'other') ? [t('Bericht möglicherweise unvollständig (der Anbieter hat die Antwort vorzeitig beendet)')] : []
}
const markNote = (u: number, m: number, q: number): string[] => [
  ...(u || m ? [t('Markiert: {u} Zahlen ohne Kennung [?], {m} Zahlen, die nicht zum Faktenblatt passen [n≠].', { u, m })] : []),
  ...(q ? [t('{q} Zitate, die so nicht in der Quelle stehen [z≠].', { q })] : [])
]
/** The sheet's foreign text a quote must stand in: the description and the report excerpts. */
const foreignTexts = (sheet: FactSheet): string[] => [...(sheet.about ? [sheet.about.text] : []), ...(sheet.reading ?? []).map((r) => r.text)]
/** The sheet's own wording a report may quote (labels, notes, reasons of gaps): only beside foreign text, which switches the quote check on. */
export const ownTexts = (sheet: FactSheet): string[] => (foreignTexts(sheet).length ? [...sheet.facts.map((f) => f.label), ...sheet.notes, ...sheet.gaps.flatMap((g) => [g.reason, `${g.what} – ${g.reason}`])] : [])
/** The description and the list of compared firms (`table`) stand after the checked texts: their figures are not the model's. */
const compose = (texts: string[], notes: string[], sheet: FactSheet, table: string | null = null): string => {
  const quote = aboutQuote(sheet)
  const limits = limitList(sheet)
  return [...texts, ...(quote ? [quote] : []), ...(table ? [table] : []), ...(limits ? [limits] : []), ...notes.map((n) => `> ${n}`), sourceList(sheet)].join('\n\n')
}
