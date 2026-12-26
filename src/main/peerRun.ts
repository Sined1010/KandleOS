// Similar companies (Ähnliche Firmen): checks the candidates one after the other and loads their figures the same way as
// the firm's own. Only types come from analysisRun.ts, so there is no import cycle at run time.
import { secDown } from '../data/sec/client.ts'
import type { Candidate } from '../data/sec/peers.ts'
import { asOfDay, isGap, type Daily, type Gap } from '../shared/analysis/asof.ts'
import { secEligible } from '../shared/analysis/coverage.ts'
import { isAdr, marketCap, priceUnit, shareAnchor, type MarketCap } from '../shared/analysis/marketCap.ts'
import { figuresOf, orderPeers, PEERS, revenueIn, revenueYear, within, type Figures, type Peer, type PeerSet } from '../shared/analysis/peers.ts'
import type { PeerPreview } from '../shared/analysis/peerList.ts'
import { nameAt } from '../shared/analysis/profile.ts'
import { t } from '../shared/i18n.ts'
import { SYMBOL_RE } from '../shared/types.ts'
import { atYear, isFinance, normalize, type Fundamentals, type SecValue } from '../shared/sec/normalize.ts'
import type { RunDeps } from './analysisRun.ts'

const NY = 'America/New_York'
const STALE_MONTHS = 18

/**
 * A firm that stopped filing (or moved to IFRS) would otherwise be judged on figures from years ago. The clock runs from
 * the last annual report in the facts: the scores read annual figures, a later 10-Q does not renew them.
 */
export function tooOld(f: Fundamentals, asOf: number): boolean {
  if (!f.lastAnnual) return false
  const limit = new Date(`${f.lastAnnual.filed}T00:00:00Z`)
  limit.setUTCMonth(limit.getUTCMonth() + STALE_MONTHS)
  return asOfDay(asOf, NY) > limit.toISOString().slice(0, 10)
}

/** The market cap from the splits and the exchange rate of a value, or why there is none; never throws. */
export async function capOf(first: Daily, f: Fundamentals, adr: boolean, asOf: number, deps: Pick<RunDeps, 'splitFactor' | 'fx'>): Promise<MarketCap | Gap> {
  if (adr) return { what: t('Börsenwert'), reason: t('Börsenwert nicht sicher: Verhältnis von gehandeltem Papier zu Aktie unbekannt') }
  const anchor = shareAnchor(f)
  const splits: Gap = { what: t('Splits'), reason: t('Splits nicht bekannt') }
  const from = priceUnit(first.currency).cur
  const last = first.candles.at(-1)
  // The day of the close the cap uses, but never after the cut-off day in New York: an Asian close is dated a day ahead.
  const fxDay = last && [asOfDay(last.time, first.timeZone), asOfDay(asOf, NY)].sort()[0]
  const [factor, fx] = await Promise.all([
    anchor ? deps.splitFactor(first.symbol, anchor, first.source, first.timeZone).catch(() => splits) : splits,
    // No error text: the sheet may go to a cloud model, and an error can name a local path.
    fxDay && from !== f.currency ? deps.fx(from, f.currency, fxDay).catch((): Gap => ({ what: t('Wechselkurs'), reason: t('Quelle hat nicht geantwortet') })) : null
  ])
  return marketCap(first, f, factor, fx)
}

export type PeerDeps = Pick<RunDeps, 'company' | 'daily' | 'fx' | 'splitFactor' | 'candidates' | 'cancelled'>
/** `needWide` (the rating): three firms must lie in the span. `limitMs`: for the whole search. */
type Options = { prices: boolean; replay: boolean; manual?: string[]; needWide?: boolean; limitMs?: number }
type Own = { symbol: string; f: Fundamentals }
/** A line to check: from the list by hand only the symbol, so no size ends that search. `ratio`: by today's list, it only orders the tries. */
type Row = { symbol: string; from?: Candidate; ratio: number | null }
/** Four at once: a 429 of the price source also stops the user's chart. */
const GROUP = 4
const STALE_PRICE_DAYS = 10
const NO_FIGURES: Figures = { pe: null, evSales: null, evEbit: null, pb: null, growth: null, margin: null, momentum: null }

const gapOf = (reason: string): Gap => ({ what: t('Ähnliche Firmen'), reason })
const noAnswer = (): string => t('Quelle hat nicht geantwortet')
const noPrices = (): string => t('Keine Kurse am Stichtag')

/** The revenue two firms are compared by. In spring the year of a firm with a fiscal year to June is still open: its newest one counts. */
const comparedRevenue = (f: Fundamentals, asOf: number): SecValue | null => revenueIn(f, revenueYear(asOf)) ?? atYear(f, 'revenue', f.yearEnds.at(-1) ?? '')

/** A revenue in US dollars, null without a rate: never the raw amount. */
async function inUsd(f: Fundamentals, x: SecValue, deps: PeerDeps): Promise<number | null> {
  if (f.currency === 'USD') return x.value
  const fx = await deps.fx(f.currency, 'USD', x.end).catch(() => null)
  return !fx || isGap(fx) ? null : x.value * fx.rate
}

/** Too few firms, with what the others fell out for: a price outage must not read like a firm without similar ones. */
function tooFew(what: string, dropped: PeerSet['dropped'], manual: boolean): Gap {
  if (!dropped.length) return gapOf(what)
  if (manual) return gapOf(`${what} (${dropped.map((x) => `${x.symbol}: ${x.reason}`).join(', ')})`)
  const count = (reason: string): number => dropped.filter((x) => x.reason === reason).length
  const reason = dropped.map((x) => x.reason).reduce((a, b) => (count(b) > count(a) ? b : a))
  return gapOf(`${what} (${t('häufigster Grund: {reason}', { reason })})`)
}

/** Finds the compared firms and their figures, or why there is no comparison; throws only on a cancel. */
export async function findPeers(own: Own, asOf: number, deps: PeerDeps, o: Options): Promise<PeerSet | Gap> {
  let late = false
  const alive = (): void => {
    // After the limit nobody reads the search any more: this only ends it.
    if (late) throw new Error('late')
    if (deps.cancelled()) throw new Error(t('Analyse abgebrochen'))
  }
  const found = search(own, asOf, deps, o, alive)
  if (o.limitMs === undefined) return found
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<Gap>((done) => {
    timer = setTimeout(() => {
      late = true
      done(gapOf(t('Dauert ohne PC zu lange')))
    }, o.limitMs)
  })
  try {
    // race() also listens to the loser, so its later error is no unhandled one.
    return await Promise.race([found, limit])
  } finally {
    clearTimeout(timer)
  }
}

async function search(own: Own, asOf: number, deps: PeerDeps, o: Options, alive: () => void): Promise<PeerSet | Gap> {
  let level: PeerSet['level'] = null
  let rows: Row[]
  // The firm's own revenue in dollars, for the sizes in a list by hand.
  let base: number | null = null
  const { f } = own
  const x = comparedRevenue(f, asOf)
  if (o.manual) {
    rows = o.manual.map((symbol) => ({ symbol, ratio: null }))
    base = x && x.value > 0 ? await inUsd(f, x, deps) : null
  } else {
    if (f.sic === null) return gapOf(t('Branche nicht bekannt'))
    if (!x || x.value <= 0) return gapOf(t('Kein Umsatz für das Vergleichsjahr'))
    const revenue = await inUsd(f, x, deps)
    if (revenue === null) return gapOf(t('Wechselkurs nicht verfügbar'))
    alive()
    // shortcut: a running search for candidates is not stopped by the limit or a cancel, give http() an abort signal if that costs too much.
    const pool = await deps.candidates(f.sic, revenueYear(asOf), revenue).catch(() => gapOf(noAnswer()))
    alive()
    if (isGap(pool)) return pool
    const ordered = orderPeers({ cik: f.cik, sic: f.sic, revenue }, pool)
    level = ordered.level
    rows = ordered.list.slice(0, PEERS.tries).map((from) => ({ symbol: from.symbol, from, ratio: from.revenue / revenue }))
  }

  const peers: Peer[] = []
  const dropped: PeerSet['dropped'] = []
  // The firms of the group an outage ended the search with: it is the reason then, whatever the others fell out for.
  let down: PeerSet['dropped'] | null = null
  const ciks = new Set([own.f.cik])
  const outside = (r: { ratio: number | null }): boolean => r.ratio !== null && !within(r.ratio, PEERS.span)
  const similar = (): number => peers.filter((p) => !outside(p)).length
  // The revenue known at the cut-off is at most twice or half the list's: beyond this no firm can still lie in the span.
  const hopeless = (r: Row): boolean => r.ratio !== null && !within(r.ratio, [PEERS.span[0] / 2, PEERS.span[1] * 2])
  const enough = (r: Row): boolean => peers.length >= PEERS.max || (outside(r) && peers.length >= PEERS.fill) || (!!o.needWide && hopeless(r) && similar() < PEERS.min)
  for (let i = 0; i < rows.length && !enough(rows[i]); i += GROUP) {
    alive()
    const group = rows.slice(i, i + GROUP)
    const got = await Promise.all(group.map((r) => check(r, f, level, base, asOf, deps, o, alive).catch(() => noAnswer())))
    // Again here: the catch above also takes the stop thrown inside check.
    alive()
    const before = dropped.length
    // In the order of the list, not of the answers.
    for (const [n, x] of got.entries()) {
      const { symbol } = group[n]
      if (enough(group[n])) break
      if (typeof x === 'string') dropped.push({ symbol, reason: x })
      else if (ciks.has(x.cik)) dropped.push({ symbol, reason: t('dieselbe Firma') })
      else {
        ciks.add(x.cik)
        peers.push(x.peer)
      }
    }
    // A source is down: every further try could cost its whole time limit.
    if (!o.manual && got.every((x) => typeof x === 'string' && (secDown(x) || x === noPrices()))) {
      down = dropped.slice(before)
      break
    }
  }
  if (o.needWide && similar() < PEERS.min && (peers.length >= PEERS.min || rows.some(outside))) {
    // Only firms of a similar size that fell out can be the cause, and only when they would have been enough.
    const lost = dropped.filter((x) => rows.some((r) => r.symbol === x.symbol && !outside(r)))
    return tooFew(t('Zu wenige Firmen ähnlicher Größe'), down ?? (similar() + lost.length >= PEERS.min ? lost : []), false)
  }
  if (peers.length < PEERS.min) return tooFew(t('Zu wenige ähnliche Firmen'), down ?? dropped, !!o.manual)
  return { level, peers, dropped, edited: !!o.manual }
}

/** One firm with its figures, or the reason it is not compared (own words only: a source's error text may name a local path). */
async function check(r: Row, own: Fundamentals, level: PeerSet['level'], base: number | null, asOf: number, deps: PeerDeps, o: Options, alive: () => void): Promise<{ cik: string; peer: Peer } | string> {
  const c = await deps.company(r.symbol)
  if (isGap(c)) return c.reason
  if (c.cik === own.cik) return t('dieselbe Firma')
  const f = normalize(c, asOf)
  if (isGap(f)) return f.reason
  if (tooOld(f, asOf)) return t('Firmendaten zu alt')
  if (isAdr(r.symbol, f, c.receipt === true)) return 'ADR'
  // It files only for its listed bonds or preferred shares (Qwest); a missing count proves nothing.
  if (f.latest.shares?.value === 0) return t('keine Stammaktien')
  let ratio = r.ratio
  if (r.from && ratio !== null) {
    const digits = level === 4 ? 1 : 10
    if (c.sic === null || Math.floor(c.sic / digits) !== Math.floor(own.sic! / digits)) return t('andere SEC-Branche')
    const x = atYear(f, 'revenue', r.from.end)
    if (!x) return t('Kein Umsatz für das Vergleichsjahr')
    alive()
    const revenue = await inUsd(f, x, deps)
    if (revenue === null) return t('Wechselkurs nicht verfügbar')
    // The SEC's lists hold wrong amounts (measured: Tigo 103.5 instead of 0.10 billion).
    if (!within(revenue / r.from.revenue, [0.5, 2])) return t('Umsatzangaben widersprechen sich')
    // The list is today's; the size shown is the one known at the cut-off.
    ratio *= revenue / r.from.revenue
  } else if (base !== null) {
    const x = comparedRevenue(f, asOf)
    alive()
    const revenue = x && x.value > 0 ? await inUsd(f, x, deps) : null
    ratio = revenue === null ? null : revenue / base
  }
  let figures = NO_FIGURES
  let currency: string | undefined
  if (o.prices) {
    alive()
    const d = await deps.daily(r.symbol, asOf).catch(() => null)
    const last = !d || isGap(d) ? undefined : d.candles.at(-1)
    if (!d || isGap(d) || !last || asOfDay(last.time, d.timeZone) < asOfDay(asOf - STALE_PRICE_DAYS * 86400, NY)) return noPrices()
    currency = d.currency
    alive()
    figures = figuresOf(f, await capOf(d, f, false, asOf, deps), d)
  }
  const ebit = atYear(f, 'operatingIncome', f.yearEnds.at(-1) ?? '')
  // Without master data a replay cannot know whether the firm had another name then.
  const name = c.master || !o.replay ? nameAt(c.name, c.master ?? { exchanges: [], formerNames: [] }, asOfDay(asOf, NY)) : null
  return { cik: c.cik, peer: { symbol: r.symbol, name: name ?? r.symbol, ratio, figures, substitute: !isFinance(f.sic) && !!ebit && ebit.mark !== 'exact', currency } }
}

/** For the list before the start: the firm's own company data, then the search without prices. `asOf` null: now. */
export async function previewPeers(symbol: string, asOf: number | null, deps: PeerDeps & Pick<RunDeps, 'now'>): Promise<PeerSet | Gap> {
  if (!secEligible(symbol)) return gapOf(t('Firmendaten nur für Firmen mit US-Börsenmeldung (SEC)'))
  const at = asOf ?? Math.floor(deps.now() / 1000)
  const c = await deps.company(symbol).catch(() => gapOf(noAnswer()))
  const f = isGap(c) ? c : normalize(c, at)
  if (isGap(f)) return f
  if (tooOld(f, at)) return gapOf(t('Firmendaten zu alt'))
  return findPeers({ symbol, f }, at, deps, { prices: false, replay: asOf !== null })
}

// One search per value and day at a time: the SEC requests of a first search must not be doubled by a second ask.
const searching = new Map<string, Promise<PeerPreview | Gap>>()

/** The list the automatic run would compare, for the window and the phone; `symbol` is foreign input. */
export function peerPreview(symbol: unknown, asOf: number | null, deps: PeerDeps & Pick<RunDeps, 'now'>): Promise<PeerPreview | Gap> {
  if (typeof symbol !== 'string' || !SYMBOL_RE.test(symbol) || !secEligible(symbol)) return Promise.resolve(gapOf(t('Firmendaten nur für Firmen mit US-Börsenmeldung (SEC)')))
  const key = `${symbol}|${asOf ?? 'now'}`
  const running = searching.get(key)
  if (running) return running
  const p = previewPeers(symbol, asOf, deps)
    .then((set): PeerPreview | Gap => {
      if (isGap(set)) return set
      const peers = set.peers.flatMap((x) => (x.ratio === null ? [] : [{ symbol: x.symbol, name: x.name, ratio: x.ratio }]))
      return set.level === null || !peers.length ? gapOf(t('Zu wenige ähnliche Firmen')) : { level: set.level, peers }
    })
    .catch(() => gapOf(noAnswer()))
    .finally(() => searching.delete(key))
  searching.set(key, p)
  return p
}
