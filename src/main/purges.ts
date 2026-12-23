// Removed phones whose analyses the user wants gone from this PC, until that is done: a crash or a file that cannot be
// read now must not make the PC forget it. Not in link-devices.*: while the keyring is locked nobody could take a wish
// back there, and a later start would delete what a backup brought in meanwhile. No electron import, for the tests.
import { readFile } from 'node:fs/promises'
import { isDevice } from '../shared/analysis/book.ts'
import { writeFileAtomic } from './atomicFile.ts'

export function createPurges(file: string) {
  /** Null when the file is there but cannot be read now. A broken one holds no wish: then nothing is deleted. */
  const read = async (): Promise<string[] | null> => {
    const text = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? '' : null))
    if (text === null) return null
    try {
      const v: unknown = JSON.parse(text)
      return Array.isArray(v) ? v.filter(isDevice) : []
    } catch {
      return []
    }
  }
  // One change at a time, or one would write back a wish another just took away.
  let queue: Promise<unknown> = Promise.resolve()
  /** Whether there was a wish before. */
  const change = (to: (ids: string[]) => string[]): Promise<boolean> => {
    const run = queue.then(async () => {
      const before = await read()
      const after = to(before ?? [])
      // Nothing to take back must not fail over a file that cannot be written.
      if (!before || before.length || after.length) await writeFileAtomic(file, JSON.stringify(after))
      return !!before?.length
    })
    queue = run.catch(() => {})
    return run
  }
  return {
    list: async () => (await read()) ?? [],
    add: (id: string) => change((ids) => [...ids.filter((x) => x !== id), id]),
    done: (id: string) => change((ids) => ids.filter((x) => x !== id)),
    clear: () => change(() => [])
  }
}
