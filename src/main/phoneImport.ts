// What the PC takes from a phone's own analyses (plan 1d-3): runs and book lines are foreign input, checked here
// without electron; analysis.ts hands in where they are stored.
import { canServe } from '../data/analysisData.ts'
import { asOfDay } from '../shared/analysis/asof.ts'
import { giveUpAt, pct, type BookEntry, type BookKind, type BookSettlement } from '../shared/analysis/book.ts'
import { parseLine, type Book, type Line } from '../shared/analysis/bookStore.ts'
import type { Backup } from '../shared/backup.ts'
import { checkImported, checkSaved, type NewAnalysis } from './analysisRun.ts'

const KINDS = ['live', 'test'] as const
type Kind = (typeof KINDS)[number]
const MAX_RUNS = 10
const MAX_BOOK_BYTES = 2 * 1024 * 1024
/** A phone writes no longer line. */
const MAX_LINE = 4000
const DAY_MS = 86400 * 1000
/** Throws when the run's file is there but cannot be read now, as hasRun. */
type RunOf = (symbol: string, id: string) => Promise<NewAnalysis | null>
interface Io<K extends BookKind> {
  /** False when the run is there already. */
  saveRun(a: NewAnalysis): Promise<boolean>
  hasRun(a: NewAnalysis): Promise<boolean>
  runOf: RunOf
  /** What the runs of phones take on the PC. */
  phoneRuns(): Promise<{ n: number; bytes: number }>
  /** Whether the PC loads the prices of this entry, and of its index, from the entry's source. */
  hasSource(e: BookEntry): boolean
  book(kind: K): Pick<Book, 'merge' | 'read'>
}

/**
 * About twice what a phone can make at most (23.12., from made-up data): a run of 775 KB (three answers of 32 000 tokens
 * and a full fact sheet), a note of 1 038 characters (ten firm names). `note` and `notes` (their number, also that of the
 * limits) keep numberCheck.ts fast, whose search for quotes grows with the square of a note's length.
 * `phoneRuns` and `phoneBytes`: all runs of phones on the PC together.
 */
export const LIMITS = { runBytes: 1536 * 1024, note: 4000, notes: 200, phoneRuns: 2000, phoneBytes: 500 * 1024 * 1024 } as const
const amount = (v: unknown): boolean => Number.isFinite(v) && (v as number) >= 0

/** Why the PC does not take a run or entry; the phone has a text for each. */
export type Why = 'size' | 'format' | 'provider' | 'clock' | 'time' | 'full' | 'noRun'
/** What the PC says to each id: taken over now, there already, or why not. */
export type Answer = 'new' | 'have' | Why
type Answers = Map<string, Answer>
const took = (a: Answer | undefined): boolean => a === 'new' || a === 'have'
/** An id may come twice: that the PC has it counts, else the first refusal. */
const note = (to: Answers, id: unknown, a: Answer): void => {
  if (typeof id === 'string' && (!to.has(id) || (took(a) && !took(to.get(id))))) to.set(id, a)
}
// The phone's own providers (aiRoute.ts CLOUD; a test keeps both equal): never a local model, nor one added later.
export const PHONE_PROVIDERS = ['anthropic', 'openai', 'google', 'deepseek', 'qwen']
const cloud = (provider: string) => PHONE_PROVIDERS.includes(provider)

/**
 * A phone's run, or why it is refused: as from a backup, but of limited size, no replay of its own, never the replay book, only
 * a cloud provider, not made in the future and with no cut-off (seconds) after it was made (ms). Only upper bounds: a
 * thesis review keeps an old cut-off.
 */
export function checkPhoneRun(v: unknown, now = Date.now()): NewAnalysis | Why {
  let a: NewAnalysis | null
  try {
    if (Buffer.byteLength(JSON.stringify(v) ?? '') > LIMITS.runBytes) return 'size'
    a = checkImported(v)
  } catch {
    // Nested by the thousand, or an object where a text belongs: one odd run must not end the whole import.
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
 * Why an entry is none a run on a phone wrote, or null: a cloud model, sources its value and index can have, the bar (seconds)
 * before the decision (ms), a cut-off of that day (a phone runs no replay; an old one would pass a known result off as a
 * forecast), no future date, and its run is on the PC: the rating of this symbol and book with the same id, made when the entry was decided
 * (runAnalysis gives both the same time) and saying the same. `e` is checked (parseBookEntry), so it may name a run file.
 */
async function refusal(e: BookEntry, kind: Kind, now: number, runOf: RunOf): Promise<Why | null> {
  if (e.book !== kind) return 'format'
  if (!cloud(e.provider)) return 'provider'
  if (!canServe(e.source, e.symbol) || (e.bench !== null && !canServe(e.benchSource, e.bench))) return 'format'
  if (e.decidedAt > now + DAY_MS) return 'clock'
  if (e.baseTime * 1000 > e.decidedAt || e.asOf * 1000 < e.decidedAt - DAY_MS) return 'time'
  const r = await runOf(e.symbol, e.id)
  return !!r && r.method === 'rating' && r.book === kind && r.symbols[0] === e.symbol && r.createdAt === e.decidedAt &&
    r.rating?.final === e.rating && r.provider === e.provider && r.model === e.model && r.asOf === e.asOf ? null : 'noRun'
}

/** A thousandfold: a reverse split or a coin's new unit the source did not adjust, an index in a collapsed currency. */
const MAX_RETURN = 100_000
/** Whole exchanges were shut for four weeks (Moscow 2022). */
const ENTRY_WITHIN = 30 * 86400

/**
 * Whether a result a phone worked out fits its entry, as settleBook gives it (the return in percent, to 0.01). Whether its
 * prices are real nobody can check here.
 */
function consistent(s: BookSettlement, e: BookEntry, now: number): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.01
  return (
    s.entryTime > e.baseTime &&
    s.entryTime <= e.asOf + ENTRY_WITHIN &&
    // `h` daily bars apart; a day of slack for the hour of a bar.
    s.exitTime >= s.entryTime + (s.h - 1) * 86400 &&
    // At most as long as the book waits for a result, here from the entry on: thinly traded values miss days.
    s.exitTime <= giveUpAt({ ...e, baseTime: s.entryTime }, s.h) &&
    s.exitTime * 1000 <= now &&
    s.ret <= MAX_RETURN &&
    near(s.ret, pct(s.entry, s.exit)) &&
    (s.benchRet === null || (e.bench !== null && s.benchRet >= -100 && s.benchRet <= MAX_RETURN && near(s.excess!, s.ret - s.benchRet)))
  )
}

// One import at a time: two at once would both take the last free place.
let queue: Promise<unknown> = Promise.resolve()
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn)
  queue = run.catch(() => {})
  return run
}

/**
 * Takes the runs and book lines a phone sends; every id sent gets its answer. None have an entry line without a readable id,
 * and a run (with its entry) whose file on the PC cannot be read now: the phone sends those again.
 */
export async function importBatch(batch: unknown, io: Io<Kind>, now = Date.now()): Promise<{ runs: Record<string, Answer>; entries: Record<string, Answer> }> {
  const b = checkPhoneBatch(batch)
  if (!b) throw new Error('bad-batch')
  const { runs, entries } = await serial(() => importPhone(b, io, now))
  return { runs: Object.fromEntries(runs), entries: Object.fromEntries(entries) }
}

/**
 * The runs and the book of a backup file: a phone's pass the checks of the transfer (not its batch size), a PC's those of a
 * backup. Returns how many runs of a phone's file were refused and are not on the PC already.
 */
export const importBackup = (b: Pick<Backup, 'from' | 'aiAnalyses' | 'decisions'>, io: Io<BookKind>, now = Date.now()): Promise<number> =>
  serial(async () => {
    if (b.from === 'phone') {
      const { refused } = await importPhone({ runs: b.aiAnalyses ?? [], books: b.decisions ?? {} }, io, now)
      let missing = 0
      for (const v of refused) if (!(await isThere(v, io.hasRun))) missing++
      return missing
    }
    for (const v of b.aiAnalyses ?? []) {
      const a = checkImported(v)
      // A file that cannot be read now stays as it is.
      if (a && !(await io.hasRun(a).catch(() => true))) await io.saveRun(a)
    }
    for (const k of ['live', 'replay', 'test'] as const) if (b.decisions?.[k]) await io.book(k).merge(b.decisions[k], k)
    return 0
  })

/** A refused run may name a file only with the id, symbol and folder checkSaved took. */
async function isThere(v: unknown, hasRun: (a: NewAnalysis) => Promise<boolean>): Promise<boolean> {
  try {
    const a = checkSaved(v)
    return !!a && (await hasRun(a))
  } catch {
    return false
  }
}

type Books = Partial<Record<Kind, string>>
async function importPhone(b: { runs: unknown[]; books: Books }, io: Io<Kind>, now: number): Promise<{ runs: Answers; entries: Answers; refused: unknown[] }> {
  const runs: Answers = new Map()
  const entries: Answers = new Map()
  const refused: unknown[] = []
  const used = b.runs.length ? await io.phoneRuns() : { n: 0, bytes: 0 }
  for (const v of b.runs) {
    const a = checkPhoneRun(v, now)
    // Over whatever the phone wrote there.
    const answer = typeof a === 'string' ? a : await takeRun({ ...a, from: 'phone', gotAt: now }, io, used)
    if (answer) note(runs, (v as { id?: unknown } | null)?.id, answer)
    if (!answer || !took(answer)) refused.push(v)
  }
  for (const kind of KINDS) if (b.books[kind]) await takeBook(b.books[kind], kind, io, now, runs, entries)
  return { runs, entries, refused }
}

/** Counts a run it saved into `used`; null when nobody can tell now whether the PC has it. */
async function takeRun(a: NewAnalysis, io: Io<Kind>, used: { n: number; bytes: number }): Promise<Answer | null> {
  const there = await io.hasRun(a).catch(() => null)
  if (there !== false) return there && 'have'
  const bytes = Buffer.byteLength(JSON.stringify(a))
  if (used.n >= LIMITS.phoneRuns || used.bytes + bytes > LIMITS.phoneBytes) return 'full'
  if (!(await io.saveRun(a))) return 'have'
  used.n++
  used.bytes += bytes
  return 'new'
}

/**
 * The entries, manual give-ups and results of a phone's book text; lessons and automatic give-ups are the PC's own. A result
 * counts only for an entry of a phone whose source the PC lacks: any other the PC works out itself. `runs`: the answers to
 * the runs of this import.
 */
async function takeBook(text: string, kind: Kind, io: Io<Kind>, now: number, runs: Answers, entries: Answers): Promise<void> {
  const there = new Map((await io.book(kind).read()).entries.map((e) => [e.id, e]))
  const fresh = new Map<string, BookEntry>()
  const rest: Line[] = []
  const seen = new Set<string>()
  for (const l of text.split('\n')) {
    const long = l.length > MAX_LINE
    const line = long ? null : parseLine(l)
    const id = line ? 'entry' in line && line.entry.id : entryId(l)
    if (id && there.has(id)) note(entries, id, 'have')
    else if (!line) note(entries, id, long ? 'size' : 'format')
    else if (!('entry' in line)) rest.push(line)
    // The first line of an id decides, as in the book: a repeated one must not read the run file again.
    else if (!seen.has(line.entry.id)) {
      const e = line.entry
      seen.add(e.id)
      const why = await refusal(e, kind, now, io.runOf).catch(() => undefined)
      if (why === undefined) continue
      const run = runs.get(e.id)
      if (!why) fresh.set(e.id, { ...e, from: 'phone', gotAt: now })
      // The reason of its run says more, and after "full" the phone tries both again.
      else note(entries, e.id, why === 'noRun' && run && !took(run) ? run : why)
    }
  }
  const results = rest.flatMap((l): Line[] => {
    if ('dropped' in l) return l.manual ? [l] : []
    if (!('settled' in l)) return []
    const e = there.get(l.settled) ?? fresh.get(l.settled)
    return e?.from === 'phone' && consistent(l.s, e, now) && !io.hasSource(e) ? [{ settled: l.settled, s: { ...l.s, by: 'phone' } }] : []
  })
  const lines = [...[...fresh.values()].map((entry): Line => ({ entry })), ...results]
  if (lines.length) await io.book(kind).merge(lines.map((l) => JSON.stringify(l)).join('\n'), kind, Math.floor(now / 1000))
  for (const id of fresh.keys()) note(entries, id, 'new')
}

/** The id in an entry line parseLine refuses, if it can be read. */
function entryId(line: string): string | null {
  try {
    const id = (JSON.parse(line) as { entry?: { id?: unknown } } | null)?.entry?.id
    return typeof id === 'string' ? id : null
  } catch {
    return null
  }
}

/** Open entries whose value or index comes from a source the PC does not use for it now; `pick` names those it uses. */
export function noSourceIds(entries: BookEntry[], open: (id: string) => boolean, pick: (symbol: string) => string[]): string[] {
  const off = (symbol: string, source: string | null) => source === null || !pick(symbol).includes(source)
  return entries.filter((e) => open(e.id) && (off(e.symbol, e.source) || (e.bench !== null && off(e.bench, e.benchSource)))).map((e) => e.id)
}
