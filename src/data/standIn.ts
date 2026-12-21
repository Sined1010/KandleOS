// Yahoo standing in for Alpaca's prices while Alpaca is down (stocks.ts stockQuotes). Only with the Yahoo extra ticked;
// candles are decided per request in stocks.ts and never start or end this.
import { outageOf, outageText, type OutageKind } from './alpaca.ts'
import { t } from '../shared/i18n.ts'
import { phaseAt } from '../shared/market.ts'
import type { Quote } from '../shared/types.ts'

export interface StandInDeps {
  /** Whether the user has Yahoo ticked, right now. */
  allowed(): boolean
  alpaca(symbols: string[]): Promise<Record<string, Quote>>
  yahoo(symbol: string): Promise<Quote>
}
export interface StandInAnswer {
  quotes: Record<string, Quote>
  error: string | null
  /** Why Yahoo stands in; null when it does not. */
  standIn: string | null
  /** Values whose Yahoo price must go from the screen: Alpaca is back and has none for them. */
  gone: string[]
}

/** How long Alpaca is left alone before it is asked again. */
const ASK_AGAIN_MS = 60_000
/** Values in the first round; after that one for each second gone by, at most a minute's worth (Finnhub's poll). */
const FIRST_ROUND = 10
const MAX_ROUND = 60

/** Yahoo itself failing (rate limit, down, no answer), not one symbol it does not know. */
export const yahooDown = (e: unknown): boolean =>
  /HTTP (429|5\d\d)$/.test((e as Error).message) || ['TimeoutError', 'TypeError', 'AbortError'].includes((e as Error).name)

/** Regular trading of a value of Alpaca's (US exchanges only). */
const inSession = (symbol: string, time: number): boolean => (phaseAt(symbol, 'America/New_York', time) ?? 'open') === 'open'

const shown = (q: Quote): number => Math.max(q.time, q.ext?.time ?? 0)

export function createStandIn(deps: StandInDeps) {
  let outage: { kind: OutageKind; askedAt: number; asking: boolean } | null = null
  // Counts the ends: a request from before one that fails late must not start a new outage.
  let epoch = 0
  let roundAt: number | undefined
  // Which value was asked when, as a running number: a clock set back would put the ones just asked first again.
  let turn = 0
  const askedIn = new Map<string, number>()
  const last = new Map<string, { from: 'alpaca' | 'yahoo'; q: Quote }>()
  const barrier = new Map<string, number>()

  /** Nothing to show from this poll; the notice stays as it is. */
  const nothing = (): StandInAnswer => ({ quotes: {}, error: null, standIn: outage && outageText(outage.kind), gone: [] })

  const end = () => {
    outage = null
    epoch++
    roundAt = undefined
  }

  /** The quote to show, given what the other source sent before. */
  function accept(symbol: string, q: Quote, from: 'alpaca' | 'yahoo'): Quote {
    const prev = last.get(symbol)
    // Without one (the app was restarted) an alarm may still come from the other source's price.
    if (prev ? prev.from !== from : deps.allowed()) {
      // IEX may have traded last minutes ago: an older price could fire an alarm set since.
      if (prev && shown(q) < shown(prev.q)) return prev.q
      // While closed any price is from before the change, however new its time is against the other source's.
      const now = Date.now() / 1000
      barrier.set(symbol, Math.max(prev ? shown(prev.q) : 0, inSession(symbol, now) ? 0 : now))
    }
    // Only a regular trade ends it: Yahoo stamps the closing price at 16:00 or just after.
    const until = barrier.get(symbol)
    if (until !== undefined && q.time > until && inSession(symbol, q.time)) barrier.delete(symbol)
    const out = barrier.has(symbol) ? { ...q, held: true as const } : q
    last.set(symbol, { from, q: out })
    return out
  }

  /** The values not asked for longest, one for each second since the last round. */
  function round(symbols: string[]): string[] {
    const now = Date.now()
    const n = roundAt === undefined ? FIRST_ROUND : Math.min(MAX_ROUND, Math.max(1, Math.floor((now - roundAt) / 1000)))
    roundAt = now
    const list = [...symbols].sort((a, b) => (askedIn.get(a) ?? 0) - (askedIn.get(b) ?? 0)).slice(0, n)
    for (const s of list) askedIn.set(s, ++turn)
    return list
  }

  async function fromYahoo(symbols: string[]): Promise<{ quotes: Record<string, Quote>; down: boolean }> {
    const quotes: Record<string, Quote> = {}
    let down = false
    const asked = epoch
    await Promise.all(
      round(symbols).map(async (s) => {
        try {
          const q = await deps.yahoo(s)
          // Ended or switched off meanwhile: Alpaca's price may already be on screen.
          if (asked === epoch) quotes[s] = accept(s, q, 'yahoo')
        } catch (e) {
          console.warn((e as Error).message)
          if (yahooDown(e)) down = true
        }
      })
    )
    return { quotes, down: down && !Object.keys(quotes).length }
  }

  /** Asks Alpaca on the side; the answer only ends the outage, the next poll fetches the prices. */
  function askAgain(symbols: string[]): void {
    const o = outage!
    const since = Date.now() - o.askedAt
    if (o.asking) return
    // The clock was set back: count from now.
    if (since < 0) o.askedAt = Date.now()
    if (since < ASK_AGAIN_MS) return
    o.askedAt = Date.now()
    o.asking = true
    deps
      .alpaca(symbols)
      .then(
        () => outage === o && end(),
        (e) => {
          const kind = outageOf(e)
          if (kind === null && outage === o) end()
          else if (kind !== null && kind !== 'unknown') o.kind = kind
        }
      )
      .finally(() => (o.asking = false))
  }

  async function standingIn(symbols: string[]): Promise<StandInAnswer> {
    askAgain(symbols)
    const { kind } = outage!
    const asked = epoch
    const { quotes, down } = await fromYahoo(symbols)
    // Ended while a slow answer was awaited: Alpaca's prices are on screen.
    if (asked !== epoch) return nothing()
    return down ? { quotes, error: outageText(kind), standIn: null, gone: [] } : { quotes, error: null, standIn: outageText(kind), gone: [] }
  }

  return {
    /** Prices of values Alpaca serves: its own, or a round of Yahoo's while it is down. */
    async quotes(symbols: string[]): Promise<StandInAnswer> {
      if (outage) return standingIn(symbols)
      const asked = epoch
      try {
        const got = await deps.alpaca(symbols)
        // Asked before the outage, answered during it: only the asking ends it.
        if (asked !== epoch || outage) return nothing()
        roundAt = undefined
        const quotes: Record<string, Quote> = {}
        for (const [s, q] of Object.entries(got)) quotes[s] = accept(s, q, 'alpaca')
        const gone = symbols.filter((s) => !got[s] && last.get(s)?.from === 'yahoo')
        for (const s of gone) last.delete(s)
        return { quotes, error: null, standIn: null, gone }
      } catch (e) {
        if (asked !== epoch) return nothing()
        const kind = outageOf(e)
        const error = (e as Error).name === 'TimeoutError' ? t('Alpaca nicht erreichbar') : (e as Error).message
        if (kind === null || kind === 'unknown' || !deps.allowed()) return { quotes: {}, error, standIn: null, gone: [] }
        const { quotes } = await fromYahoo(symbols)
        if (asked !== epoch || !deps.allowed()) return nothing()
        if (Object.keys(quotes).length) outage ??= { kind, askedAt: Date.now(), asking: false }
        // Another poll may have started it, with this round's values unknown to Yahoo.
        return outage ? { quotes, error: null, standIn: outageText(outage.kind), gone: [] } : { quotes, error, standIn: null, gone: [] }
      }
    },
    /** The outage Yahoo stands in for, or null. */
    reason: (): OutageKind | null => outage?.kind ?? null,
    /** The user changed the source. */
    reset(): void {
      end()
      askedIn.clear()
      last.clear()
      barrier.clear()
    }
  }
}
