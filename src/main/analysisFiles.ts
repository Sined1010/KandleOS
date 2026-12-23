// Saved own-analysis runs on disk, without electron so tests and the backup can use them: one folder per symbol,
// one per watchlist folder, one file per run.
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { symbolFolder } from '../shared/types.ts'
import { checkImported, checkSaved, type NewAnalysis } from './analysisRun.ts'
import { writeFileAtomic } from './atomicFile.ts'

// The "_" prefix cannot come from symbolFolder (SYMBOL_RE starts with a letter, digit or ^), so a folder never meets a symbol.
export const watchDir = (root: string, id: string): string => join(root, `_folder-${id}`)

export const runDir = (root: string, a: Pick<NewAnalysis, 'symbols' | 'folderId'>): string =>
  a.folderId ? watchDir(root, a.folderId) : join(root, symbolFolder(a.symbols[0]))

/** Newest runs of one folder; only well-formed files, anything else in the folder would break the panel. */
export async function listRuns(dir: string, max = 20): Promise<NewAnalysis[]> {
  try {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, max)
    const read = (f: string) => readFile(join(dir, f), 'utf8').then((s) => checkSaved(JSON.parse(s))).catch(() => null)
    return (await Promise.all(files.map(read))).filter((a): a is NewAnalysis => a !== null)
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

const fileOf = (root: string, a: NewAnalysis): string => join(runDir(root, a), `${a.id}.json`)

/** Whether a run is saved here; `a` must have passed checkSaved, its fields name the file. */
export const hasRun = (root: string, a: NewAnalysis): Promise<boolean> => stat(fileOf(root, a)).then(() => true, () => false)

/** Saves a run from a backup; an existing file is never overwritten and a run checkImported refuses is not written. */
export async function saveRunIfNew(root: string, a: NewAnalysis): Promise<boolean> {
  if (!checkImported(a)) return false
  await mkdir(runDir(root, a), { recursive: true })
  if (await hasRun(root, a)) return false
  await writeFileAtomic(fileOf(root, a), JSON.stringify(a))
  return true
}
