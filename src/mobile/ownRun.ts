// The phone's own analysis (no usable PC): the same run as on the PC, with a cloud model and the phone's
// own key, no forecast model, and its own book. api.ts loads this file on first use.
import { dailyCandles, sourcesOf, type Loader } from '../data/analysisData.ts'
import { binanceDaily } from '../data/binance.ts'
import { plainHttp, type Http } from '../data/http.ts'
import type { SecCache } from '../data/sec/client.ts'
import { companyFor } from '../data/sec/company.ts'
import { secInsider } from '../data/sec/insider.ts'
import { candidatePool } from '../data/sec/peers.ts'
import { homeIsins } from '../data/isin.ts'
import { splitFactorOf, stockCandles, yahooDescription } from '../data/stocks.ts'
import { ecbFx } from '../data/ecb.ts'
import { ratesFor, tenYearFor } from '../data/rates.ts'
import { isGap } from '../shared/analysis/asof.ts'
import { bookSummary, horizonsOf, type BookData, type BookEntry, type BookView } from '../shared/analysis/book.ts'
import { coverageOf, type MethodId, type SourceChoice } from '../shared/analysis/coverage.ts'
import { getLang, t } from '../shared/i18n.ts'
import { isCrypto } from '../shared/types.ts'
import { fixed } from '../renderer/src/lib/format.ts'
import { checkRunRequest, runAnalysis, settleDue, SOURCE_ID_RE, type NewAnalysis, type RunDeps, type RunRequest, type Step } from '../main/analysisRun.ts'
import { chat, chatTools, waitForPause } from '../main/llm.ts'
import { peerPreview } from '../main/peerRun.ts'
import { noSourceIds } from '../main/phoneImport.ts'
import { CLOUD, type CloudProvider } from './aiRoute.ts'
import { deadline } from './linkClient.ts'
import type { OwnBook, PcSide } from './ownBook.ts'
import type { Kind, OwnStore } from './ownStore.ts'

export interface OwnOpts {
  store: OwnStore
  /** The phone's key of a provider (SecureStore `ai-<provider>`); never logged, returned or put into a text. */
  key: (p: CloudProvider) => Promise<string | null>
  finnhub: () => string
  cancelled: () => boolean
  onStep(s: Step): void
  /** Counted by chat and chatTools: a failed run returns no tokens, but they are billed. */
  used: { in: number; out: number }
  /** The SEC answers in the app's files (secCache.ts). */
  secCache: SecCache
  /** KandleNative.keepScreenOn: with the screen off the app has no internet. */
  screen?: (on: boolean) => Promise<void>
  /** The paired PC and what it has of this phone: those entries are the PC's to settle and to write lessons for. */
  side(): Promise<PcSide>
}

/** The most one model request may take; a request's own shorter limit counts (a follow-up step). */
export const MODEL_LIMIT_MS = 600_000
// capHttp limits only the pauses between bytes. Inside http(), not around chat: an answer after the limit then changes
// nothing, not even the provider's pause after a 429, which a new run would meet.
const limited: Http = (url, init) =>
  deadline(plainHttp(url, init), Math.min(init.timeoutMs, MODEL_LIMIT_MS)).catch((e: Error) => {
    // The phone's own HTTP may notice the timeout first (netError). Either way the provider may have done the work.
    throw e.message === 'timeout' || e.name === 'TimeoutError' ? new Error(t('Keine Antwort vom Server. Die Anfrage kann beim Anbieter trotzdem Geld kosten.')) : e
  })

const isCloud = (p: string): p is CloudProvider => CLOUD.includes(p as CloudProvider)
const key = async (o: OwnOpts, p: string) => (isCloud(p) ? o.key(p) : null)
const isKind = (k: unknown): k is Kind => k === 'live' || k === 'test'

/** The source answered that it has no such value (stocks.ts, alpaca.ts, binance.ts), not that it is disturbed or refuses. */
const notThere = (e: unknown, symbol: string): boolean => {
  const { message } = e as Error
  return /HTTP (400|404|422)\)?$/.test(message) || message === t('Symbol nicht gefunden – Tipp: Firmenname in die Suche eingeben') || message === t('Keine Kursdaten für {symbol}', { symbol })
}

/** `held`: the book entry the run made, for saveRun. */
type OwnDeps = RunDeps & { held(): BookEntry | null }

/** The deps of one run (its book entry is held in here) or one settling; `side`: as it was at the start. */
export function ownDeps(o: OwnOpts, side: PcSide): OwnDeps {
  const books: Partial<Record<Kind, ReturnType<OwnBook['forRun']>>> = {}
  // A phone often loses its network half way, and giving up is for good: only a value whose source answered counts, with
  // prices (then: who sent them) or with "not there". Any other error leaves the entry open.
  const answered = new Map<string, string | undefined>()
  const noted = <T>(symbol: string, prices: Promise<T>, by: (d: T) => string | undefined) =>
    prices.then(
      (d) => (answered.set(symbol, by(d)), d),
      (e) => {
        if (notThere(e, symbol)) answered.set(symbol, undefined)
        throw e
      }
    )
  const load: Loader = {
    stock: (s) => noted(s, stockCandles(s, '1D', o.finnhub(), false), (d) => d.provider),
    binance: (s, limit) => noted(s, binanceDaily(s, limit), () => undefined)
  }
  // stockCandles swallows Finnhub's errors and asks Yahoo: only prices from Finnhub show that it answered.
  const clear = (symbol: string, source: string | null) => answered.has(symbol) && (source !== 'Finnhub' || answered.get(symbol) === 'finnhub')
  return {
    held: () => books.live?.held() ?? books.test?.held() ?? null,
    daily: (symbol, asOf) => dailyCandles(symbol, asOf, load),
    // Loaded on use: its imports carry no .ts extension, so node (the tests) cannot load it.
    events: async (symbol) => (await import('../data/events/symbolEvents')).symbolEvents(symbol, o.finnhub()),
    rates: (asOf, currency) => ratesFor(asOf, currency, { cache: o.secCache, now: () => Date.now(), version: __APP_VERSION__ }),
    chat: async (r) => {
      const a = await chat(r, await key(o, r.provider), limited)
      o.used.in += a.tokensIn
      o.used.out += a.tokensOut
      return a
    },
    chatTools: async (r) => {
      const a = await chatTools(r, await key(o, r.provider), limited)
      o.used.in += a.tokensIn
      o.used.out += a.tokensOut
      return a
    },
    waitForModel: (r) => waitForPause(r, o.cancelled),
    canUseTools: async (provider) => (isCloud(provider) ? { ok: true } : { ok: false, reason: t('Werkzeuge mit diesem Anbieter noch nicht möglich') }),
    forecast: async () => {
      throw new Error(t('Nur mit dem PC möglich'))
    },
    modelReady: async () => false,
    record: async () => null,
    saved: (symbol, id) => o.store.saved(symbol, id, side.pcId),
    book: (kind) => {
      // Replay runs only on the PC (runOwn refuses them).
      if (kind === 'replay') throw new Error(t('Nur mit dem PC möglich'))
      const { book } = (books[kind] ??= o.store.book(kind).forRun(side))
      return {
        ...book,
        settle: async (id, h, r) => {
          const e = r === 'unsettleable' && (await book.due()).find((x) => x.id === id)
          // Cancelled (or timed out before a change of PC): the sources may be other ones by now.
          if (e && (o.cancelled() || !(clear(e.symbol, e.source) && (e.bench === null || clear(e.bench, e.benchSource))))) return
          await book.settle(id, h, r)
        }
      }
    },
    // The side now, not the one of the start: the PC may just have taken the entry.
    mine: async (kind, id) => isKind(kind) && o.store.book(kind).paysLesson(id, await o.side()),
    now: () => Date.now(),
    lang: getLang,
    onStep: (s) => o.onStep(s),
    cancelled: o.cancelled,
    appVersion: __APP_VERSION__,
    // shortcut: phone skips the Xetra list (~5 MB per cold start), so a .DE/.F line's own ISIN is unknown and only a German
    // ISIN surely is that line (AHLA.DE is Alibaba's receipt line); upgrade once the phone keeps a Xetra list in its files.
    company: async (symbol) => {
      const c = await companyFor(symbol, { cache: o.secCache, now: () => Date.now(), version: __APP_VERSION__ }, (s) => homeIsins(s, { xetra: false }))
      return !isGap(c) && /\.(DE|F)$/.test(symbol) && !c.isin?.startsWith('DE') ? { what: t('Firmendaten'), reason: t('Firmendaten am Handy für diese Zeile nicht sicher zuzuordnen') } : c
    },
    // No refusal for .DE/.F as above: insiders belong to the firm, not to one line of its shares.
    insider: (symbol, asOf) => secInsider(symbol, asOf, { cache: o.secCache, now: () => Date.now(), version: __APP_VERSION__ }, (s) => homeIsins(s, { xetra: false })),
    // Decision 4 (18.12.): the reports run to tens of MB, too much for the phone alone.
    risks: async () => ({ what: t('Risiken im Jahresbericht'), reason: t('Nur mit dem PC möglich') }),
    reasons: async () => ({ what: t('Begründungen aus dem Lagebericht'), reason: t('Nur mit dem PC möglich') }),
    description: yahooDescription,
    tenYear: (asOf, currency) => tenYearFor(asOf, currency, { cache: o.secCache, now: () => Date.now(), version: __APP_VERSION__ }),
    fx: (from, to, day) => ecbFx(from, to, day, __APP_VERSION__),
    splitFactor: splitFactorOf,
    candidates: (sic, year, revenue) => candidatePool(sic, year, revenue, { cache: o.secCache, now: () => Date.now(), version: __APP_VERSION__ }),
    peerLimitMs: 60_000,
    // runOwn takes cloud providers only: no local server to ask.
    contextLength: async () => null,
    noModelReason: t('Nur mit dem PC möglich')
  }
}

let running = false
/** An own run is under way: no second one until it ends. */
export const ownRunning = (): boolean => running
const holds = new Set<{ why: string }>()
/** Keeps own runs out (`why`: what a start says then) during an import, which ends in a reload, or a pairing, which changes the price source; null when one is under way. The returned function lets them in again. */
export function holdRuns(why: string): (() => void) | null {
  if (running) return null
  const hold = { why }
  holds.add(hold)
  return () => void holds.delete(hold)
}

/** One own run: every refusal comes before any model call; the result stays on the phone. `over`: tests only. */
export async function runOwn(reqArg: RunRequest, o: OwnOpts, over: Partial<RunDeps> = {}): Promise<NewAnalysis> {
  if (running) throw new Error(t('Es läuft bereits eine Analyse'))
  for (const { why } of holds) throw new Error(why)
  running = true
  try {
    const req = checkRunRequest(reqArg)
    if (!isCloud(req.provider) || req.serverUrl !== undefined || req.asOf !== undefined || req.book === 'replay' || req.method === 'scenarios')
      throw new Error(t('Nur mit dem PC möglich'))
    if (!(await o.key(req.provider))) throw new Error(t('Kein API-Key für {provider} hinterlegt', { provider: req.provider }))
    const deps = { ...ownDeps(o, await o.side()), ...over }
    await o.store.beforeRun(req.provider).catch((e: Error) => {
      throw new Error(t('Der Speicher dieses Handys ist voll oder nicht lesbar ({error}). Die Analyse wurde nicht gestartet und kostet nichts.', { error: e.message }))
    })
    await o.screen?.(true).catch(() => {})
    try {
      const a = await runAnalysis(req, deps)
      // A run that cannot be saved fails like any other (token sentence below).
      await o.store.saveRun(a, deps.held())
      return a
    } catch (e) {
      const { in: tin, out } = o.used
      if (tin + out <= 0) throw e
      // On a line of its own (the panel keeps line breaks); also after a cancel, as those tokens are billed too.
      throw new Error(`${(e as Error).message}\n${t('Bereits verbrauchte Tokens (werden berechnet): {in} ein, {out} aus', { in: fixed(tin, 0), out: fixed(out, 0) })}`)
    } finally {
      await o.screen?.(false).catch(() => {})
    }
  } finally {
    running = false
  }
}

/** The list the automatic run would compare (the picker): the same deps as a run, no prices; the phone has no replay. */
export const ownPeers = async (symbol: unknown, o: OwnOpts) => peerPreview(symbol, null, ownDeps(o, await o.side()))

/** What the phone can load: no forecast model. */
export function ownCoverage(method: MethodId, symbols: string[], ctx: SourceChoice & { hasFinnhub: boolean }) {
  return coverageOf(method, symbols, { ...ctx, hasModel: false }).map((r) =>
    r.part === 'forecast' ? { ...r, reason: t('Kurs-Szenarien nur mit dem PC') }
      : r.part === 'company' && method === 'filing' && r.state !== 'none' ? { part: r.part, state: 'none' as const, reason: t('Nur mit dem PC möglich') } : r)
}

/** The open entries that are the phone's to settle. */
const ownDue = async (o: OwnOpts, kind: Kind): Promise<BookEntry[]> => o.store.book(kind).forRun(await o.side()).book.due()

/** The table and the entries without a source to a book. Paired, the phone uses the PC's sources (link.ts), so this holds for the PC's entries too. */
export function bookViewOf(o: OwnOpts, data: BookData): BookView {
  const closed = new Set([...data.settled, ...data.dropped].map((r) => `${r.id}#${r.h}`))
  const open = data.entries.filter((e) => horizonsOf(e).some((h) => !closed.has(`${e.id}#${h}`)))
  const hasFinnhub = !!o.finnhub()
  return { ...data, rows: bookSummary(data.entries, data.settled), noSource: noSourceIds(open, () => true, (s) => sourcesOf(s, hasFinnhub)) }
}

/** The phone's book as it is on disk (settling is its own call). */
export async function ownBook(o: OwnOpts, kind: unknown): Promise<BookView> {
  if (!isKind(kind)) return { rows: [], entries: [], settled: [], dropped: [], lessons: {} }
  return bookViewOf(o, await o.store.book(kind).view(await o.side()))
}

/** Settles the due entries of one kind (a failure leaves them for the next time), then returns the book. `over`: tests only. */
export async function ownSettle(o: OwnOpts, kind: unknown, over: Partial<RunDeps> = {}): Promise<BookView> {
  if (isKind(kind)) {
    try {
      const deps = { ...ownDeps(o, await o.side()), ...over }
      const book = deps.book(kind)
      const now = Math.floor(deps.now() / 1000)
      await settleDue(book, await book.due(), (s) => deps.daily(s, now), now)
    } catch {
      // Shown as it is.
    }
  }
  return ownBook(o, kind)
}

/** Open own stock entries of both books: another price source could never settle them. */
export const openStock = async (o: OwnOpts): Promise<number> =>
  [...(await ownDue(o, 'live')), ...(await ownDue(o, 'test'))].filter((e) => !isCrypto(e.symbol)).length

/** `now` in Unix seconds, the phone's own clock (never one sent in). */
export const ownGiveUp = (store: OwnStore, kind: unknown, id: unknown, now = Date.now() / 1000): Promise<boolean> =>
  isKind(kind) && typeof id === 'string' && SOURCE_ID_RE.test(id) ? store.book(kind).giveUp(id, now) : Promise.resolve(false)
