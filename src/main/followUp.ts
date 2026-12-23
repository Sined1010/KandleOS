// The follow-up after the first fact sheet: the model may ask for a few more figures with the tools of tools.ts.
// It never costs the analysis: an error, a timeout or a reached limit only ends it, with a note for the report.
import { eventsAsOf } from '../data/analysisData.ts'
import { asOfDay, daysBack, isGap, type Daily, type Gap } from '../shared/analysis/asof.ts'
import type { FactSheet } from '../shared/analysis/facts.ts'
import { followUpMessages } from '../shared/analysis/prompts.ts'
import { alreadyAsked, checkCall, FETCH_REASONS, fillNews, fillPeer, fillReturn, fillSection, FOLLOW_UP, type CallLog } from '../shared/analysis/tools.ts'
import type { Risk } from '../shared/sec/filingText.ts'
import type { EventsResult } from '../shared/events.ts'
import { t } from '../shared/i18n.ts'
import { costOf, type ChatMessage, type ToolCall, type ToolStep } from './llm.ts'

export interface FollowUpDeps {
  ask(messages: ChatMessage[], timeoutMs: number): Promise<ToolStep>
  daily(symbol: string, asOf: number): Promise<Daily | Gap>
  events(symbol: string): Promise<EventsResult>
  now(): number
  cancelled(): boolean
  local: boolean
  /** The index already on the sheet; refused as a peer. */
  bench?: string
  /** The report's risks without group titles: number n is risks[n - 1]. */
  risks?: Risk[]
  /** Source line and day of the excerpts taken from the report. */
  report?: { source: string; date: string }
}

export interface FollowUpResult {
  calls: CallLog[]
  stopped?: string
  tokens: { in: number; out: number }
  added: number
}

// The model's own words, cut short: only strings, on one line (they go back into the prompt), at most 60 characters.
function argText(c: ToolCall): string {
  const a = (c.args && typeof c.args === 'object' ? c.args : {}) as Record<string, unknown>
  if (typeof a.number === 'number') return `R${a.number}`.slice(0, 60)
  const [symbol, from, to] = ['symbol', 'from', 'to'].map((k) => (typeof a[k] === 'string' ? (a[k] as string) : ''))
  return (c.name === 'return_between' ? `${symbol} ${from}…${to}` : symbol).replace(/\s+/g, ' ').slice(0, 60)
}

/** Asks the model step by step for missing figures and adds them to the sheet; `loaded` gets the peers' prices. */
export async function followUp(sheet: FactSheet, loaded: Map<string, Daily>, deps: FollowUpDeps): Promise<FollowUpResult> {
  const halt = () => {
    if (deps.cancelled()) throw new Error(t('Analyse abgebrochen'))
  }
  const calls: CallLog[] = []
  const tokens = { in: 0, out: 0 }
  const counts: Record<string, number> = {}
  const peers: string[] = []
  const seen = new Set<string>()
  const asOfText = asOfDay(sheet.asOf, loaded.get(sheet.symbols[0])?.timeZone)
  const start = deps.now()
  const env = deps.local ? 'local' : 'cloud'
  let stopped: string | undefined
  let lastIn = 0

  for (let i = 0; ; i++) {
    halt()
    // Limits are checked between steps only: calls already paid for still run. The next step costs about the last one's input plus its answer.
    if (i === FOLLOW_UP.steps || tokens.in + tokens.out + lastIn + FOLLOW_UP.maxTokens > FOLLOW_UP.tokens || deps.now() - start >= FOLLOW_UP.totalMs[env]) {
      stopped = t('Nachholen beendet: Grenze erreicht')
      break
    }
    let step: ToolStep
    try {
      step = await deps.ask(followUpMessages(sheet, alreadyAsked(calls)), FOLLOW_UP.stepMs[env])
    } catch (e) {
      halt()
      const cost = costOf(e)
      if (cost && cost !== 'none') {
        tokens.in += cost.in
        tokens.out += cost.out
      }
      stopped = t('Nachholen abgebrochen: {reason}', { reason: (e as Error).message })
      break
    }
    tokens.in += step.tokensIn
    tokens.out += step.tokensOut
    lastIn = step.tokensIn
    // Some local servers send calls with a plain stop: only the calls decide.
    if (!step.calls.length) {
      if (step.stop === 'length') stopped = t('Nachholen abgebrochen: Antwort zu lang')
      else if (step.stop === 'other') stopped = t('Nachholen abgebrochen: Antwort des Modells nicht lesbar')
      break
    }

    for (const [n, c] of step.calls.entries()) {
      const log = (outcome: CallLog['outcome'], ids: number[] = [], reason?: string, args = argText(c)) =>
        calls.push({ name: c.name.replace(/\s+/g, ' ').slice(0, 40), args, outcome, ids, ...(reason && { reason }) })
      if (n >= FOLLOW_UP.callsPerStep) {
        log('limit')
        continue
      }
      const ok = checkCall(c, { method: sheet.method, symbols: sheet.symbols, peers, asOfDay: asOfText, counts, bench: deps.bench, risks: deps.risks?.length })
      if (!ok.ok) {
        log('refused', [], ok.reason)
        continue
      }
      const args = ok.name === 'filing_section' ? `R${ok.number}` : ok.name === 'return_between' ? `${ok.symbol} ${ok.from}…${ok.to}` : ok.symbol
      const key = `${ok.name}|${args}`
      if (seen.has(key)) {
        log('repeat', [], undefined, args)
        continue
      }
      seen.add(key)
      counts[ok.name] = (counts[ok.name] ?? 0) + 1
      halt()
      const done = (ids: number[], none: string) => (ids.length ? log('added', ids, undefined, args) : log('none', [], none, args))
      const [facts, notes, gaps] = [sheet.facts.length, sheet.notes.length, sheet.gaps.length]
      try {
        if (ok.name === 'peer') {
          const base = loaded.get(sheet.symbols[0])
          const d = base && (await deps.daily(ok.symbol, sheet.asOf).catch(() => null))
          if (!base) done([], FETCH_REASONS.noPrices())
          else if (!d || isGap(d)) log('failed', [], FETCH_REASONS.noPrices(), args)
          else {
            loaded.set(ok.symbol, d)
            peers.push(ok.symbol)
            done(fillPeer(sheet, base, d), FETCH_REASONS.noPrices())
          }
        } else if (ok.name === 'filing_section') {
          const r = deps.risks![ok.number! - 1]
          if (fillSection(sheet, r, ok.number!, deps.report?.source ?? '', deps.report?.date ?? '')) log('added', [], undefined, args)
          else log('limit', [], undefined, args)
        } else if (ok.name === 'news') {
          // A second ask for the same symbol is a repeat above, so its events are loaded at most once per run.
          const tz = loaded.get(ok.symbol)?.timeZone
          const now = Math.floor(deps.now() / 1000)
          const ev = eventsAsOf(await deps.events(ok.symbol), sheet.asOf, now, tz)
          // A partial window still holds headlines up to the cut-off; only when there are none, missing is unknown, never "no further headlines".
          if (fillNews(sheet, ev.news, tz)) log('added', [], undefined, args)
          else if (ev.missing.includes('news')) done([], (daysBack(sheet.asOf, now) >= 1 && ev.gaps[ev.missing.indexOf('news')]?.reason) || FETCH_REASONS.newsUnavailable())
          else done([], FETCH_REASONS.noMoreNews())
        } else {
          const d = loaded.get(ok.symbol)
          if (!d) done([], FETCH_REASONS.noPrices())
          else done(fillReturn(sheet, d, ok.from!, ok.to!), FETCH_REASONS.noPricesInRange())
        }
      } catch {
        halt()
        sheet.facts.length = facts
        sheet.notes.length = notes
        sheet.gaps.length = gaps
        // No error text: the sheet and this log go to the model, and an error can name a local path.
        log('failed', [], FETCH_REASONS.failed(), args)
      }
    }
  }
  return { calls, ...(stopped && { stopped }), tokens, added: calls.filter((c) => c.outcome === 'added').length }
}
