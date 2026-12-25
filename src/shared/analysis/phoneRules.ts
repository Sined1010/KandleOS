// What the PC's import (main/phoneImport.ts) and the phone itself both hold a run, a result or an entry to.
import type { NewAnalysis } from '../../main/analysisRun.ts'
import { giveUpAt, pct, type BookEntry, type BookSettlement, type H } from './book.ts'

/**
 * About twice what a phone can make at most (23.12., from made-up data): a run of 775 KB (three answers of 32 000 tokens
 * and a full fact sheet), a note of 1 038 characters (ten firm names), 1 117 facts; far more than the 28 gaps and 2 calls
 * seen in tests. `note` and the numbers of notes (also that of the limits), facts and gaps keep numberCheck.ts fast: it
 * searches them all for each quote, which grows with the square of a note's length.
 * `phoneRuns` and `phoneBytes`: all runs of phones on the PC together; `onePhoneRuns` and `onePhoneBytes`: of each phone.
 */
export const LIMITS = { runBytes: 1536 * 1024, note: 4000, notes: 200, facts: 2000, gaps: 500, calls: 500, phoneRuns: 2000, phoneBytes: 500 * 1024 * 1024, onePhoneRuns: 1000, onePhoneBytes: 250 * 1024 * 1024 } as const

const amount = (v: unknown): boolean => Number.isFinite(v) && (v as number) >= 0
/** Why a run (checked by checkImported) is not taken over from another device or a file, or null. The estimate of cost and duration (cost.ts) reads the last two. */
export function overLimits(a: NewAnalysis): 'size' | 'format' | null {
  if (new TextEncoder().encode(JSON.stringify(a)).length > LIMITS.runBytes) return 'size'
  for (const list of [a.sheet.notes, a.sheet.limits ?? []]) if (list.length > LIMITS.notes || list.some((n) => n.length > LIMITS.note)) return 'size'
  if (a.sheet.facts.length > LIMITS.facts || a.sheet.gaps.length > LIMITS.gaps || (a.followUp?.calls?.length ?? 0) > LIMITS.calls) return 'size'
  if ([a.rating?.reason, a.rating?.risk].some((x) => x && x.length > LIMITS.note)) return 'size'
  if (a.durationSec !== undefined && !amount(a.durationSec)) return 'format'
  return a.tokens !== undefined && !(amount(a.tokens?.in) && amount(a.tokens?.out)) ? 'format' : null
}

/**
 * In percent: 121, 151, 201 and 301 times the price. A reverse split of 1:100 the source did not adjust alone gives
 * +9 900 %; what is left is for the value's own rise meanwhile, to 1.2, 1.5, 2 and 3 times.
 */
const MAX_RETURN: Record<H, number> = { 5: 12_000, 20: 15_000, 60: 20_000, 120: 30_000 }
/** Whole exchanges were shut for four weeks (Moscow 2022). */
const ENTRY_WITHIN = 30 * 86400

/**
 * Whether a result another device worked out fits its entry, as settleBook gives it (the return in percent, to 0.01).
 * Whether its prices are real nobody can check here.
 */
export function consistent(s: BookSettlement, e: BookEntry, now: number): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.01
  return (
    s.entryTime > e.baseTime &&
    s.entryTime <= e.asOf + ENTRY_WITHIN &&
    // `h` daily bars apart; a day of slack for the hour of a bar.
    s.exitTime >= s.entryTime + (s.h - 1) * 86400 &&
    // At most as long as the book waits for a result, here from the entry on: thinly traded values miss days.
    s.exitTime <= giveUpAt({ ...e, baseTime: s.entryTime }, s.h) &&
    s.exitTime * 1000 <= now &&
    s.ret <= MAX_RETURN[s.h] &&
    near(s.ret, pct(s.entry, s.exit)) &&
    (s.benchRet === null || (e.bench !== null && s.benchRet >= -100 && s.benchRet <= MAX_RETURN[s.h] && near(s.excess!, s.ret - s.benchRet)))
  )
}

/** Open entries whose value or index comes from a source the PC does not use for it now; `pick` names those it uses. */
export function noSourceIds(entries: BookEntry[], open: (id: string) => boolean, pick: (symbol: string) => string[]): string[] {
  const off = (symbol: string, source: string | null) => source === null || !pick(symbol).includes(source)
  return entries.filter((e) => open(e.id) && (off(e.symbol, e.source) || (e.bench !== null && off(e.bench, e.benchSource)))).map((e) => e.id)
}
