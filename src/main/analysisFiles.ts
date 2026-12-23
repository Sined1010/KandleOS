// Saved own-analysis runs on disk, without electron so tests and the backup can use them: one folder per symbol,
// one per watchlist folder, one file per run.
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isObj, symbolFolder } from '../shared/types.ts'
import { checkImported, checkSaved, type NewAnalysis } from './analysisRun.ts'
import { writeFileAtomic } from './atomicFile.ts'

// The "_" prefix cannot come from symbolFolder (SYMBOL_RE starts with a letter, digit or ^), so a folder never meets a symbol.
export const watchDir = (root: string, id: string): string => join(root, `_folder-${id}`)

export const runDir = (root: string, a: Pick<NewAnalysis, 'symbols' | 'folderId'>): string =>
  a.folderId ? watchDir(root, a.folderId) : join(root, symbolFolder(a.symbols[0]))

/**
 * Newest runs of one folder; only well-formed files, anything else in the folder would break the panel. `maxBytes`: stops
 * at the first that would exceed it, so only older ones are missing (ownStore.ts setPcRuns); the newest always comes.
 */
export async function listRuns(dir: string, max = 20, maxBytes = Infinity): Promise<NewAnalysis[]> {
  try {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, max)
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

/** Every run in every subfolder of the analysis root (tool-models.json is a file there, not a folder). */
export async function allRuns(root: string): Promise<NewAnalysis[]> {
  try {
    const dirs = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory())
    return (await Promise.all(dirs.map((d) => listRuns(join(root, d.name), Infinity)))).flat()
  } catch {
    return []
  }
}

/**
 * How many saved runs came from a phone, and their bytes. The index beside the folders holds the size of every file seen
 * (0: a run of the PC itself), so each is read once: a deleted one drops out, a new one is read, without a usable index
 * all are. A folder or file that cannot be read now, or holds no run, counts as none and is looked at again next time.
 */
export async function phoneRuns(root: string): Promise<{ n: number; bytes: number }> {
  const index = join(root, 'phone-runs.json')
  const old: unknown = await readFile(index, 'utf8').then(JSON.parse).catch(() => null)
  const known = new Map(isObj(old) ? Object.entries(old) : [])
  const sizes = new Map<string, number>()
  let fresh = false
  for (const d of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory()) continue
    for (const f of await readdir(join(root, d.name)).catch(() => [])) {
      if (!f.endsWith('.json')) continue
      const name = `${d.name}/${f}`
      let size = known.get(name)
      if (typeof size !== 'number') {
        // One at a time: together they may be hundreds of MB.
        const text = await readFile(join(root, d.name, f), 'utf8').catch(() => '')
        const run = runIn(text)
        if (!run) continue
        size = run.from === 'phone' ? Buffer.byteLength(text) : 0
        fresh = true
      }
      sizes.set(name, size as number)
    }
  }
  // Only a memory: without it the next count reads the files again.
  if (fresh || sizes.size !== known.size) await writeFileAtomic(index, JSON.stringify(Object.fromEntries(sizes))).catch(() => {})
  const phones = [...sizes.values()].filter((n) => n > 0)
  return { n: phones.length, bytes: phones.reduce((a, b) => a + b, 0) }
}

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
  if (v && !a) throw new Error('unknown run')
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
