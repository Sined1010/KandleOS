// What the PC takes from a phone's own analyses (plan 1d-3): runs and book lines are foreign input, checked here
// without electron; analysis.ts hands in where they are stored.
import { asOfDay } from '../shared/analysis/asof.ts'
import type { BookEntry, BookKind } from '../shared/analysis/book.ts'
import { phoneLines, type Book } from '../shared/analysis/bookStore.ts'
import type { Backup } from '../shared/backup.ts'
import { checkImported, checkSaved, type NewAnalysis } from './analysisRun.ts'

const KINDS = ['live', 'test'] as const
type Kind = (typeof KINDS)[number]
const MAX_RUNS = 10
const MAX_BOOK_BYTES = 2 * 1024 * 1024
const DAY_MS = 86400 * 1000
type RunOf = (symbol: string, id: string) => Promise<NewAnalysis | null>
type Io<K extends BookKind> = { saveRun(a: NewAnalysis): Promise<boolean>; runOf: RunOf; book(kind: K): Pick<Book, 'merge'> }

/**
 * About twice what a phone can make at most (23.12., from made-up data): a run of 775 KB (three answers of 32 000 tokens
 * and a full fact sheet), a note of 1 038 characters (ten firm names). `note` and `notes` (their number, also that of the
 * limits) keep numberCheck.ts fast, whose search for quotes grows with the square of a note's length.
 */
export const LIMITS = { runBytes: 1536 * 1024, note: 4000, notes: 200, phoneRuns: 2000 } as const
/** Runs go 5 deep (a run's followUp.calls[].ids[]); structuredClone and JSON.stringify give up at some thousand. */
const MAX_DEPTH = 20
/** Level by level, never by recursion: no depth can crash it. */
function tooDeep(v: unknown): boolean {
  let level = [v]
  for (let d = 0; level.length; d++) {
    if (d > MAX_DEPTH) return true
    level = level.flatMap((x) => (x && typeof x === 'object' ? Object.values(x) : [])).filter((x) => x && typeof x === 'object')
  }
  return false
}
const amount = (v: unknown): boolean => Number.isFinite(v) && (v as number) >= 0

/** Why the PC does not take a run or entry; the phone has a text for each. */
export type Why = 'size' | 'format' | 'provider' | 'clock' | 'time' | 'full' | 'noRun'
// The phone's own providers (aiRoute.ts CLOUD; a test keeps both equal): never a local model, nor one added later.
export const PHONE_PROVIDERS = ['anthropic', 'openai', 'google', 'deepseek', 'qwen']
const cloud = (provider: string) => PHONE_PROVIDERS.includes(provider)

/**
 * A phone's run, or why it is refused: as from a backup, but of limited size, no replay of its own, never the replay book, only
 * a cloud provider, not made in the future and with no cut-off (seconds) after it was made (ms). Only upper bounds: a
 * thesis review keeps an old cut-off.
 */
export function checkPhoneRun(v: unknown, now = Date.now()): NewAnalysis | Why {
  if (tooDeep(v)) return 'format'
  let a: NewAnalysis | null
  try {
    if (Buffer.byteLength(JSON.stringify(v) ?? '') > LIMITS.runBytes) return 'size'
    a = checkImported(v)
  } catch {
    // An object where a text belongs can throw: one odd run must not end the whole import.
    return 'format'
  }
  if (!a) return 'format'
  for (const list of [a.sheet.notes, a.sheet.limits ?? []]) if (list.length > LIMITS.notes || list.some((n) => n.length > LIMITS.note)) return 'size'
  if ([a.rating?.reason, a.rating?.risk].some((x) => x && x.length > LIMITS.note)) return 'size'
  // The sheet's symbols stand in the instructions to the model (prompts.ts). A comparison leaves out values without prices.
  const known = new Set<unknown>(a.symbols)
  const named: unknown = a.sheet.symbols
  if (!Array.isArray(named) || !named.length || named.length > a.symbols.length || !named.every((x) => known.has(x))) return 'format'
  // The panel's estimate of cost and duration (cost.ts) reads both.
  if (a.durationSec !== undefined && !amount(a.durationSec)) return 'format'
  if (a.tokens !== undefined && !(amount(a.tokens?.in) && amount(a.tokens?.out))) return 'format'
  // Only a thesis review of a PC's replay run is marked replay on a phone; it writes no book.
  if ((a.replay && a.method !== 'thesis') || (a.book !== undefined && a.book !== 'live' && a.book !== 'test')) return 'format'
  if (!cloud(a.provider)) return 'provider'
  // The id as runAnalysis builds it: the lists are sorted by it. First the time, so asOfDay only gets a real one.
  if (a.id.split('_')[1] !== String(a.createdAt) || !a.id.startsWith(asOfDay(Math.floor(a.createdAt / 1000)))) return 'format'
  if (a.createdAt > now + DAY_MS) return 'clock'
  return a.asOf * 1000 > a.createdAt + DAY_MS ? 'time' : a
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
 * (runAnalysis gives both the same time) and saying the same. transfer.ts sends the books after the runs. Give-ups pass (phoneLines checked them,
 * merge their expected end).
 */
async function plausible(line: string, kind: Kind, now: number, runOf: RunOf, seen: Set<string>): Promise<boolean> {
  const e = (JSON.parse(line) as { entry?: BookEntry }).entry
  if (!e) return true
  // The first line of an id decides, as in the book: a repeated one must not read the run file again.
  if (seen.has(e.id)) return false
  seen.add(e.id)
  if (!cloud(e.provider) || e.baseTime * 1000 > e.decidedAt || e.decidedAt > now + DAY_MS) return false
  const r = await runOf(e.symbol, e.id)
  return !!r && r.method === 'rating' && r.book === kind && r.symbols[0] === e.symbol && r.createdAt === e.decidedAt &&
    r.rating?.final === e.rating && r.provider === e.provider && r.model === e.model && r.asOf === e.asOf
}

/**
 * Saves the checked runs and merges the book lines a phone may send. `kept`: runs now on the PC (also ones already
 * there), `refused`: readable ids of runs refused; `lines`: book lines that were new.
 */
export async function importBatch(batch: unknown, io: Io<Kind>, now = Date.now()): Promise<{ kept: string[]; refused: string[]; lines: number }> {
  const b = checkPhoneBatch(batch)
  if (!b) throw new Error('bad-batch')
  const { refused, ...r } = await importPhone(b, io, now)
  return { ...r, refused: refused.map((v) => (v as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string' && !!id) }
}

/**
 * The runs and the book of a backup file: a phone's pass the checks of the transfer (not its batch size), a PC's those of a
 * backup. Returns how many runs of a phone's file were refused and are not on the PC already.
 */
export async function importBackup(b: Pick<Backup, 'from' | 'aiAnalyses' | 'decisions'>, io: Io<BookKind> & { hasRun(a: NewAnalysis): Promise<boolean> }, now = Date.now()): Promise<number> {
  if (b.from === 'phone') {
    const { refused } = await importPhone({ runs: b.aiAnalyses ?? [], books: b.decisions ?? {} }, io, now)
    let missing = 0
    for (const v of refused) if (!(await isThere(v, io.hasRun))) missing++
    return missing
  }
  for (const v of b.aiAnalyses ?? []) {
    const a = checkImported(v)
    if (a) await io.saveRun(a)
  }
  for (const k of ['live', 'replay', 'test'] as const) if (b.decisions?.[k]) await io.book(k).merge(b.decisions[k], k)
  return 0
}

/** A refused run may name a file only with the id, symbol and folder checkSaved took. */
async function isThere(v: unknown, hasRun: (a: NewAnalysis) => Promise<boolean>): Promise<boolean> {
  try {
    const a = checkSaved(v)
    return !!a && (await hasRun(a))
  } catch {
    return false
  }
}

async function importPhone(b: { runs: unknown[]; books: Partial<Record<Kind, string>> }, io: Io<Kind>, now: number): Promise<{ kept: string[]; refused: unknown[]; lines: number }> {
  const kept: string[] = []
  const refused: unknown[] = []
  for (const v of b.runs) {
    const a = checkPhoneRun(v, now)
    if (typeof a === 'object') {
      await io.saveRun(a)
      kept.push(a.id)
    } else refused.push(v)
  }
  let lines = 0
  for (const kind of KINDS) {
    const text = b.books[kind]
    if (!text) continue
    const ok: string[] = []
    const seen = new Set<string>()
    // phoneLines has checked each entry (id and symbol formats), so they may name a run file.
    for (const l of phoneLines(text, kind).split('\n')) if (l && (await plausible(l, kind, now, io.runOf, seen))) ok.push(l)
    lines += await io.book(kind).merge(ok.join('\n'), kind, Math.floor(now / 1000))
  }
  return { kept, refused, lines }
}

/** Open entries whose value or index comes from a source the PC does not use for it now; `pick` names those it uses. */
export function noSourceIds(entries: BookEntry[], open: (id: string) => boolean, pick: (symbol: string) => string[]): string[] {
  const off = (symbol: string, source: string | null) => source === null || !pick(symbol).includes(source)
  return entries.filter((e) => open(e.id) && (off(e.symbol, e.source) || (e.bench !== null && off(e.bench, e.benchSource)))).map((e) => e.id)
}
