// What the PC takes from a phone's own analyses (plan 1d-3): runs and book lines are foreign input, checked here
// without electron; analysis.ts hands in where they are stored.
import type { BookEntry } from '../shared/analysis/book.ts'
import { phoneLines, type Book } from '../shared/analysis/bookStore.ts'
import { checkImported, type NewAnalysis } from './analysisRun.ts'

const KINDS = ['live', 'test'] as const
type Kind = (typeof KINDS)[number]
const MAX_RUNS = 10
const MAX_BOOK_BYTES = 2 * 1024 * 1024
const DAY_MS = 86400 * 1000
type RunOf = (symbol: string, id: string) => Promise<NewAnalysis | null>
// The phone's own providers (aiRoute.ts CLOUD; a test keeps both equal): never a local model, nor one added later.
export const PHONE_PROVIDERS = ['anthropic', 'openai', 'google', 'deepseek', 'qwen']
const cloud = (provider: string) => PHONE_PROVIDERS.includes(provider)

/**
 * A phone's run: as from a backup, but never a replay, never the replay book, only a cloud provider, not made in the
 * future and with no cut-off (seconds) after it was made (ms). Only upper bounds: a thesis review keeps an old cut-off.
 */
export function checkPhoneRun(v: unknown, now = Date.now()): NewAnalysis | null {
  const a = checkImported(v)
  const ok =
    a &&
    (a.book === undefined || a.book === 'live' || a.book === 'test') &&
    a.replay === undefined &&
    cloud(a.provider) &&
    a.createdAt <= now + DAY_MS &&
    a.asOf * 1000 <= a.createdAt + DAY_MS
  return ok ? a : null
}

export function checkPhoneBatch(v: unknown): { runs: unknown[]; books: Partial<Record<Kind, string>> } | null {
  const { runs, books = {} } = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  if (!Array.isArray(runs) || runs.length > MAX_RUNS || !books || typeof books !== 'object' || Array.isArray(books)) return null
  const out: Partial<Record<Kind, string>> = {}
  for (const [k, text] of Object.entries(books)) {
    if (!KINDS.includes(k as Kind) || typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_BOOK_BYTES) return null
    out[k as Kind] = text
  }
  return { runs, books: out }
}

/**
 * An entry line a run could have written: a cloud model, the bar (seconds) before the decision (ms), no future date,
 * and its run is on the PC: the rating of this symbol and book with the same id, made when the entry was decided
 * (runAnalysis gives both the same time). transfer.ts sends the books after the runs. Give-ups pass (phoneLines checked them,
 * merge their expected end).
 */
async function plausible(line: string, kind: Kind, now: number, runOf: RunOf): Promise<boolean> {
  const e = (JSON.parse(line) as { entry?: BookEntry }).entry
  if (!e) return true
  if (!cloud(e.provider) || e.baseTime * 1000 > e.decidedAt || e.decidedAt > now + DAY_MS) return false
  const r = await runOf(e.symbol, e.id)
  return !!r && r.method === 'rating' && r.book === kind && r.symbols[0] === e.symbol && r.createdAt === e.decidedAt
}

/**
 * Saves the checked runs and merges the book lines a phone may send. `kept`: runs now on the PC (also ones already
 * there), `refused`: readable ids of runs refused; `lines`: book lines that were new.
 */
export async function importBatch(
  batch: unknown,
  io: { saveRun(a: NewAnalysis): Promise<boolean>; runOf: RunOf; book(kind: Kind): Pick<Book, 'merge'> },
  now = Date.now()
): Promise<{ kept: string[]; refused: string[]; lines: number }> {
  const b = checkPhoneBatch(batch)
  if (!b) throw new Error('bad-batch')
  const kept: string[] = []
  const refused: string[] = []
  for (const v of b.runs) {
    const a = checkPhoneRun(v, now)
    if (a) {
      await io.saveRun(a)
      kept.push(a.id)
    } else {
      const id = (v as { id?: unknown } | null)?.id
      if (typeof id === 'string' && id) refused.push(id)
    }
  }
  let lines = 0
  for (const kind of KINDS) {
    const text = b.books[kind]
    if (!text) continue
    const ok: string[] = []
    // phoneLines has checked each entry (id and symbol formats), so they may name a run file.
    for (const l of phoneLines(text, kind).split('\n')) if (l && (await plausible(l, kind, now, io.runOf))) ok.push(l)
    lines += await io.book(kind).merge(ok.join('\n'), kind, Math.floor(now / 1000))
  }
  return { kept, refused, lines }
}

/** Open entries whose value or index comes from a source the PC does not use for it now; `pick` names those it uses. */
export function noSourceIds(entries: BookEntry[], open: (id: string) => boolean, pick: (symbol: string) => string[]): string[] {
  const off = (symbol: string, source: string | null) => source === null || !pick(symbol).includes(source)
  return entries.filter((e) => open(e.id) && (off(e.symbol, e.source) || (e.bench !== null && off(e.bench, e.benchSource)))).map((e) => e.id)
}
