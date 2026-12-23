// A debug phone hands its own runs and book lines to the PC once the link is back (plan 1d-3, way 2). Only what the PC
// confirmed leaves the outbox; a failed call ends the round and deletes nothing. No Capacitor here.
import type { NewAnalysis } from '../main/analysisRun.ts'
import { ownRunning } from './ownGate.ts'
import type { OwnStore } from './ownStore.ts'
import type { Call } from './remote.ts'

type Kind = 'live' | 'test'
type Batch = { runs: NewAnalysis[]; books: Partial<Record<Kind, string>> }
type Result = { sent: number; kept: number; refused: number; skipped: number }

const KINDS: Kind[] = ['live', 'test']
const GROUP = 10
// The link takes 8 MB per body, and the JSON goes sealed and in base64.
const MAX_CALL = 3 * 1024 * 1024
// A longer book text makes the PC refuse the whole call (phoneImport.ts).
const MAX_BOOK = 2 * 1024 * 1024
const COPY_MS = 30 * 60 * 1000
const NONE: Record<Kind, string> = { live: '', test: '' }

const bytes = (s: string) => new TextEncoder().encode(s).length
// Room for the keys, brackets and commas around each item.
const sizeOf = (v: unknown) => bytes(JSON.stringify(v)) + 16

/** Books last: the PC takes an entry only once its run is there. At most 10 runs and 3 MB per call. Too large alone: left, counted. */
function plan(runs: NewAnalysis[], books: Record<Kind, string>): { batches: Batch[]; skipped: number } {
  const batches: Batch[] = []
  let skipped = 0
  let cur: Batch = { runs: [], books: {} }
  let size = 64
  const items = [...runs.map((r) => ({ run: r })), ...KINDS.filter((k) => books[k]).map((k) => ({ kind: k }))]
  for (const it of items) {
    const n = 'run' in it ? sizeOf(it.run) : sizeOf(books[it.kind])
    if (64 + n > MAX_CALL || ('kind' in it && bytes(books[it.kind]) > MAX_BOOK)) {
      skipped++
      continue
    }
    if (size + n > MAX_CALL || ('run' in it && cur.runs.length === GROUP)) {
      batches.push(cur)
      cur = { runs: [], books: {} }
      size = 64
    }
    if ('run' in it) cur.runs.push(it.run)
    else cur.books[it.kind] = books[it.kind]
    size += n
  }
  if (cur.runs.length || Object.keys(cur.books).length) batches.push(cur)
  return { batches, skipped }
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

/** Both PC book texts, or null if either call fails or answers oddly. */
async function copiesFrom(call: Call): Promise<Record<Kind, string> | null> {
  try {
    const live = await call('analysis.bookText', 'live', 15_000)
    const test = await call('analysis.bookText', 'test', 15_000)
    return typeof live === 'string' && typeof test === 'string' ? { live, test } : null
  } catch {
    return null
  }
}

// When a PC last answered unknown-op (its packaged app takes no runs yet): every hello would upload up to 3 MB again only to be refused.
let refusedAt: number | null = null

async function round(pc: Call, store: OwnStore, now: number): Promise<Result> {
  // A running own run may have written its book line but not yet its run: the PC would drop the line. The next hello sends it.
  if (ownRunning() || (refusedAt !== null && now - refusedAt <= COPY_MS)) return { sent: 0, kept: 0, refused: 0, skipped: 0 }
  const call: Call = (op, args, ms) =>
    pc(op, args, ms).catch((e: unknown) => {
      if ((e as Error)?.message === 'unknown-op') refusedAt = now
      throw e
    })
  const p = await store.pending()
  const { batches, skipped } = plan(p.runs, p.books)
  const res: Result = { sent: 0, kept: 0, refused: 0, skipped }
  if (!batches.length) {
    const age = await store.copyAge()
    if (age !== null && age <= COPY_MS) return res
    const copies = await copiesFrom(call)
    if (copies) await store.confirmSent([], NONE, copies)
    return res
  }
  for (const b of batches) {
    // A timeout after the PC wrote is harmless: importing the same ids again changes nothing there.
    const reply = (await call('analysis.import', b, 60_000).catch(() => null)) as { kept?: unknown; refused?: unknown } | null
    if (!reply || !strings(reply.kept) || !strings(reply.refused)) return res
    // Foreign input: only ids of this call may leave the outbox.
    const ids = new Set(b.runs.map((r) => r.id))
    const kept = reply.kept.filter((id) => ids.has(id))
    const refused = reply.refused.filter((id) => ids.has(id))
    const copies = await copiesFrom(call)
    // Without copies the own lines stay (the PC merges first-wins by id), or they would vanish from the phone's book.
    await store.confirmSent([...kept, ...refused], copies ? { ...NONE, ...b.books } : NONE, copies ?? undefined)
    res.sent += b.runs.length
    res.kept += kept.length
    res.refused += refused.length
    if (!copies) return res
  }
  return res
}

let running: Promise<Result> | null = null

/** One round at a time; a second call while one runs gets that round's result. */
export function transfer(call: Call, store: OwnStore, now = Date.now()): Promise<Result> {
  return (running ??= round(call, store, now).finally(() => (running = null)))
}

/** For tests only. */
export function resetTransfer(): void {
  refusedAt = null
}
