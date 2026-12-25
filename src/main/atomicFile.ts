import { readFileSync, renameSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'

// Writes of the same file run one after another: two renames onto one target at once fail on Windows (EPERM).
const queues = new Map<string, Promise<unknown>>()

// A virus scanner or the search indexer holds a just-written file for a moment on Windows; the rename then fails.
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])
export const isBusy = (e: unknown): boolean => BUSY.has((e as NodeJS.ErrnoException).code ?? '')

/** Windows refuses a rename while a virus scanner holds the new file for a moment. */
export async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await rename(from, to)
    } catch (e) {
      if (i >= 9 || !BUSY.has((e as NodeJS.ErrnoException).code ?? '')) throw e
      await new Promise((r) => setTimeout(r, 50 + i * 25))
    }
  }
}

/** Write to a temp file, then rename over the target: a crash leaves the old or the new file, never none or half. */
export function writeFileAtomic(path: string, data: string | Uint8Array, mode = 0o600): Promise<void> {
  const run = (queues.get(path) ?? Promise.resolve()).then(async () => {
    try {
      // One left by a crash or put there by another user: written into, it would keep its rights, a link would lead elsewhere.
      await rm(path + '.tmp', { force: true, maxRetries: 3 })
      await writeFile(path + '.tmp', data, { mode, flag: 'wx' })
      await renameRetry(path + '.tmp', path)
    } catch (e) {
      // A half-written (disk full) or unrenamed temp file must not stay behind: next to a backup it is unencrypted.
      await rm(path + '.tmp', { force: true, maxRetries: 3 }).catch(() => {})
      throw e
    }
  })
  const done = run.catch(() => {})
  queues.set(path, done)
  void done.then(() => queues.get(path) === done && queues.delete(path))
  return run
}

/**
 * The own store for an import, which keeps parts of it: held by another program, it must not count as missing (throws).
 * `replace`: the app could not read it at the start either; importing a backup is then the way out.
 */
export function readForImport(path: string, replace: boolean, read?: (p: string) => string): string | null {
  try {
    return readOrSetAside(path, Date.now(), read)
  } catch (e) {
    if (replace) return null
    throw e
  }
}

/**
 * A JSON file's text, or null when there is none. An empty or cut-off file is renamed to `<name>.broken-<now>.json`
 * first: the app then starts with its defaults, and its first save must not overwrite the only copy of the user's data.
 * A file that is there but cannot be read (held by another program) or set aside throws: the caller must not save.
 */
export function readOrSetAside(path: string, now = Date.now(), read = (p: string) => readFileSync(p, 'utf8')): string | null {
  let text: string
  for (let i = 0; ; i++) {
    try {
      text = read(path)
      break
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? ''
      if (code === 'ENOENT') return null
      // Held for a moment (virus scanner at start): a short wait, or the whole session would save nothing.
      if (i >= 4 || !BUSY.has(code)) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 + i * 25)
    }
  }
  try {
    JSON.parse(text)
    return text
  } catch {
    renameSync(path, path.replace(/(\.json)?$/, `.broken-${now}.json`))
    return null
  }
}
