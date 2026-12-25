// Saved own-analysis runs on disk, without electron so tests and the backup can use them: one folder per symbol,
// one per watchlist folder, one file per run.
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { FROM_FILE } from '../shared/analysis/book.ts'
import type { StoredRun } from '../shared/backup.ts'
import { isObj, symbolFolder } from '../shared/types.ts'
import { checkImported, checkSaved, SOURCE_ID_RE, UNKNOWN_RUN, type NewAnalysis } from './analysisRun.ts'
import { writeFileAtomic } from './atomicFile.ts'

// The "_" prefix cannot come from symbolFolder (SYMBOL_RE starts with a letter, digit or ^), so a folder never meets a symbol.
export const watchDir = (root: string, id: string): string => join(root, `_folder-${id}`)

export const runDir = (root: string, a: Pick<NewAnalysis, 'symbols' | 'folderId'>): string =>
  a.folderId ? watchDir(root, a.folderId) : join(root, symbolFolder(a.symbols[0]))

/**
 * Newest runs of one folder; only well-formed files, anything else in the folder would break the panel. `maxBytes`: stops
 * at the first that would exceed it, so only older ones are missing (ownStore.ts setPcRuns); the newest always comes.
 * `keep`: ids that also come when they are older, as long as they are there.
 */
export async function listRuns(dir: string, max = 20, maxBytes = Infinity, keep: string[] = []): Promise<NewAnalysis[]> {
  try {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse().filter((f, i) => i < max || keep.includes(f.slice(0, -5)))
    const runs: NewAnalysis[] = []
    let bytes = 0
    // One at a time: together, big ones would hold up the main process.
    for (const f of files) {
      const text = await readFile(join(dir, f), 'utf8').catch(() => '')
      bytes += Buffer.byteLength(text)
      if (runs.length && bytes > maxBytes) break
      const a = checkSaved(runIn(text))
      if (a) runs.push(a)
    }
    return runs
  } catch {
    return []
  }
}

/**
 * Every run for the backup, the first to go into it first: the PC's own before those of a phone, the newest first. One that
 * cannot be read has no text; `whole`: false when a folder could not be read, so there may be more.
 */
export async function storedRuns(root: string): Promise<{ runs: StoredRun[]; whole: boolean }> {
  const runs: (StoredRun & { id: string; phone: boolean })[] = []
  const { sizes, broken, whole } = await sizesIn(root)
  for (const name of broken) runs.push({ size: 0, text: async () => null, id: basename(name), phone: false })
  for (const [name, bytes] of sizes) {
    const path = join(root, name)
    // Null: deleted since.
    const size = await stat(path).then((s) => s.size, (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : 0))
    const text = async (): Promise<string | null> => {
      const a = checkSaved(runIn(await readFile(path, 'utf8').catch(() => '')))
      return a && JSON.stringify(a)
    }
    if (size !== null) runs.push({ size, text, id: basename(name), phone: bytes !== 0 })
  }
  // The id starts with the day and ends with the time.
  return { runs: runs.sort((x, y) => Number(x.phone) - Number(y.phone) || (x.id < y.id ? 1 : -1)), whole }
}

/**
 * Every run's file with its size when a phone sent it. The index beside the folders holds the size of every file seen
 * (0: a run of the PC itself, below 0: a phone's from a file; a phone's with its id behind it), so each is read once: a deleted one drops out, a new one is read, without a usable index
 * all are. A folder or file that cannot be read now (`unread`), or holds no run, counts as none and is looked at again next time.
 * `broken`: the files named as a run that gave none; `whole`: whether every folder could be read.
 */
async function sizesIn(root: string): Promise<{ sizes: Map<string, number>; devices: Map<string, string>; unread: number; broken: string[]; whole: boolean }> {
  const index = join(root, 'phone-runs.json')
  const old: unknown = await readFile(index, 'utf8').then(JSON.parse).catch(() => null)
  const known = new Map(isObj(old) ? Object.entries(old) : [])
  const sizes = new Map<string, number>()
  const devices = new Map<string, string>()
  let fresh = false
  let unread = 0
  const broken: string[] = []
  let whole = true
  const failed = (e: NodeJS.ErrnoException): never[] => {
    if (e.code !== 'ENOENT') {
      unread++
      whole = false
    }
    return []
  }
  for (const d of await readdir(root, { withFileTypes: true }).catch(failed)) {
    if (!d.isDirectory()) continue
    for (const f of await readdir(join(root, d.name)).catch(failed)) {
      if (!f.endsWith('.json')) continue
      const name = `${d.name}/${f}`
      const noted = known.get(name)
      let [size, device]: unknown[] = Array.isArray(noted) ? noted : [noted]
      // A phone's without its id: from an index of before.
      if (typeof size !== 'number' || (size > 0 && typeof device !== 'string')) {
        // One at a time: together they may be hundreds of MB.
        // A run is named by its id: any other file is none a phone sent, so nothing has to wait for it.
        const isRun = SOURCE_ID_RE.test(basename(f, '.json'))
        const text = await readFile(join(root, d.name, f), 'utf8').catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return null
          if (isRun) unread++
          return ''
        })
        if (text === null) continue
        const run = runIn(text)
        if (!run) {
          if (isRun) broken.push(name)
          continue
        }
        // Not `from`: a thesis review of a phone's run has it too, but is the PC's own.
        // What the user took from a file must not take the places of the paired phones.
        device = typeof run.device === 'string' ? run.device : ''
        size = run.gotAt === undefined ? 0 : run.device === FROM_FILE ? -Buffer.byteLength(text) : Buffer.byteLength(text)
        fresh = true
      }
      sizes.set(name, size as number)
      if ((size as number) > 0) devices.set(name, device as string)
    }
  }
  // Only a memory: without it the next count reads the files again.
  if (fresh || sizes.size !== known.size) await writeFileAtomic(index, JSON.stringify(Object.fromEntries([...sizes].map(([name, n]) => [name, n > 0 ? [n, devices.get(name)] : n])))).catch(() => {})
  return { sizes, devices, unread, broken, whole }
}

/** How many saved runs came from a phone (`device`: from this one), and their bytes. */
export async function phoneRuns(root: string, device?: string): Promise<{ n: number; bytes: number }> {
  const { sizes, devices } = await sizesIn(root)
  const phones = [...sizes].filter(([name, n]) => n > 0 && (!device || devices.get(name) === device)).map(([, n]) => n)
  return { n: phones.length, bytes: phones.reduce((a, b) => a + b, 0) }
}

/**
 * The files of the runs that came from this phone, as each file itself says; `unread`: how many could not be read now, so
 * nobody knows.
 */
// shortcut: reads every run of every phone (at most 500 MB, phoneRules.ts LIMITS), keep the phone in the index if that gets slow.
export async function runsOf(root: string, device: string): Promise<{ files: string[]; unread: number }> {
  const all = await sizesIn(root)
  let { unread } = all
  const files: string[] = []
  for (const [name, size] of all.sizes) {
    if (!size) continue
    const path = join(root, name)
    const text = await readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') unread++
      return ''
    })
    const run = runIn(text)
    if (run?.from === 'phone' && run.device === device) files.push(path)
  }
  return { files, unread }
}

/** For good; one that is gone already is fine. */
export const removeRun = (path: string): Promise<void> => rm(path, { force: true })

/** What claims to be a run in a file's text, unchecked; null for an empty, cut-off or foreign file. */
function runIn(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text)
    return isObj(v) && 'format' in v ? v : null
  } catch {
    return null
  }
}

/**
 * A saved run; null when there is none or its file is broken, so a good one may take its place. Throws when that is not
 * sure: the file cannot be read now, or holds a run this app does not know (of a newer one). The symbol, folder and id name
 * the file, so they must be checked.
 */
export async function readRun(root: string, at: Pick<NewAnalysis, 'symbols' | 'folderId'>, id: string): Promise<NewAnalysis | null> {
  const text = await readFile(join(runDir(root, at), `${id}.json`), 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return ''
    throw e
  })
  const v = runIn(text)
  const a = v && checkSaved(v)
  if (v && !a) throw new Error(UNKNOWN_RUN)
  return a
}

/** Whether a run is saved here; throws as readRun. */
export const hasRun = async (root: string, a: NewAnalysis): Promise<boolean> => (await readRun(root, a, a.id)) !== null

/** Saves a run from a phone or a backup; a run that is there is never overwritten and one checkImported refuses is not written. */
export async function saveRunIfNew(root: string, a: NewAnalysis): Promise<boolean> {
  if (!checkImported(a)) return false
  await mkdir(runDir(root, a), { recursive: true })
  if (await hasRun(root, a)) return false
  await writeFileAtomic(join(runDir(root, a), `${a.id}.json`), JSON.stringify(a))
  return true
}
