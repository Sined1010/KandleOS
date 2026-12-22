// The store file on the phone. Written as temp file + rename, so an app killed mid-write never leaves
// a half file behind; if it died between the two, the finished temp file is still there to read.

export interface Files {
  read(p: string): Promise<string | null>
  write(p: string, s: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  remove(p: string): Promise<void>
}

import { STORE_VERSION, storeShapeOk } from '../shared/storeShape.ts'
import { isObj } from '../shared/types.ts'

const FILE = 'store.json'

/** Readable for this app: JSON in the right shape, or one from a newer version (kept; the app asks to update). */
const isJson = (s: string | null): s is string => {
  if (s === null) return false
  try {
    const v = JSON.parse(s)
    return isObj(v) && ((typeof v.version === 'number' && v.version > STORE_VERSION) || storeShapeOk(v.state, v.version))
  } catch {
    return false
  }
}

/** A file's text, or null only when it is not there: one that is there but cannot be read (out of memory, I/O error)
 * must not look like a first start, or the app would save its defaults over it. */
export async function readOrMissing(read: () => Promise<string>, exists: () => Promise<boolean>): Promise<string | null> {
  try {
    return await read()
  } catch (e) {
    if (await exists()) throw e
    return null
  }
}

export async function readStore(f: Files, now = Date.now(), setAside = () => {}): Promise<string | null> {
  const main = await f.read(FILE)
  if (isJson(main)) return main
  const tmp = await f.read(FILE + '.tmp')
  if (isJson(tmp)) return tmp
  // The app starts with its defaults and saves them: keep the unreadable file for the user instead of overwriting it.
  if (main !== null) {
    await f.rename(FILE, `store.broken-${now}.json`)
    setAside()
  }
  return null
}

/** A whole file as temp file + rename, so a kill mid-write never leaves a half file at `path`. */
export async function writeFileAtomic(f: Files, path: string, s: string): Promise<void> {
  await f.write(path + '.tmp', s)
  await f.rename(path + '.tmp', path)
}

let queue: Promise<unknown> = Promise.resolve()

/** Writes in call order; each write finishes before the next starts. */
export function writeAtomic(f: Files, s: string): Promise<void> {
  const run = queue.then(() => writeFileAtomic(f, FILE, s))
  queue = run.catch(() => {})
  return run
}

/**
 * The page's saves and an import of a backup. From the start of an import on the page saves nothing (its state would
 * go over the imported one) until it reloads; if the import fails, it may save again.
 */
export function createStoreSaver(f: Files, first: string | null) {
  let last = first
  let importing = false
  return {
    /** The newest text handed in, also one whose write failed. */
    text: () => last,
    /** False during an import; throws when the write fails. */
    save: async (s: string): Promise<boolean> => {
      if (importing) return false
      last = s
      await writeAtomic(f, s)
      return true
    },
    /** `build` gets the current store text. The write waits for the saves before it (writeAtomic's queue). */
    replace: async (build: (own: string | null) => string): Promise<void> => {
      importing = true
      try {
        await writeAtomic(f, build(last))
      } catch (e) {
        importing = false
        throw e
      }
    }
  }
}
