// Removed phones whose analyses the user wants gone from this PC, until that is done: a crash or a file that cannot be
// read now must not make the PC forget it. Not in link-devices.*: while the keyring is locked nobody could take a wish
// back there, and a later start would delete what a backup brought in meanwhile. No electron import, for the tests.
import { readFile } from 'node:fs/promises'
import { isDevice } from '../shared/analysis/book.ts'
import { t } from '../shared/i18n.ts'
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
      if (!before || before.join() !== after.join()) await writeFileAtomic(file, JSON.stringify(after))
      return !!before?.length
    })
    queue = run.catch(() => {})
    return run
  }
  /** Throws when nobody can tell now. */
  const has = async (id: string): Promise<boolean> => {
    const ids = await read()
    if (!ids) throw new Error('unread')
    return ids.includes(id)
  }
  return {
    list: async () => (await read()) ?? [],
    has,
    add: (id: string) => change((ids) => [...ids.filter((x) => x !== id), id]),
    /** Throws when nobody can tell now whether there is one: a list written anew would lose the wishes for other phones. */
    done: async (id: string) => {
      if (await has(id)) await change((ids) => ids.filter((x) => x !== id))
    },
    clear: () => change(() => [])
  }
}

type Purges = ReturnType<typeof createPurges>
interface Drops {
  purges: Pick<Purges, 'list' | 'has' | 'add' | 'done'>
  /** Deletes for good what this phone sent, if that is still `wanted` when its turn comes (phoneImport.ts dropPhone). */
  drop(id: string, wanted: () => Promise<boolean>): Promise<void>
}

async function dropNoted(id: string, { purges, drop }: Drops): Promise<void> {
  await drop(id, () => purges.has(id))
  // Left standing, the wish only makes the next start look once more.
  await purges.done(id).catch((e) => console.error('Löschen der Handy-Analysen, Notiz:', e))
}

/**
 * Removes a phone, `withData` also what it sent. That wish is noted first: ended after the removal, the next start deletes;
 * ended before it, the phone is still paired and the next start drops the wish (finishRemovals). Deleted only once the phone is
 * locked out, or a transfer still running would write it all again. Without `withData` an old wish, left by a removal that
 * failed, goes first, or the next start would delete after all.
 */
export async function removePhone<T>(id: string, withData: boolean, io: Drops & { remove(id: string): Promise<T> }): Promise<T> {
  await (withData ? io.purges.add(id) : io.purges.done(id)).catch((e) => {
    console.error('Löschen der Handy-Analysen, Notiz:', e)
    throw new Error(
      withData
        ? t('Das Handy wurde nicht entfernt und nichts gelöscht: Das Löschen ließ sich nicht vormerken. Bitte versuche es noch einmal.')
        : t('Das Handy wurde nicht entfernt: Ein früherer Auftrag, seine Analysen zu löschen, ließ sich nicht zurücknehmen. Bitte versuche es noch einmal.')
    )
  })
  if (!withData) return io.remove(id)
  let removed: T
  try {
    removed = await io.remove(id)
  } catch (e) {
    await io.purges.done(id).catch((x) => console.error('Löschen der Handy-Analysen, Notiz:', x))
    throw e
  }
  await dropNoted(id, io).catch((e) => {
    console.error('Löschen der Handy-Analysen:', e)
    throw new Error(t('Das Handy ist entfernt, aber seine Analysen ließen sich nicht alle löschen. KandleOS versucht es beim nächsten Start noch einmal.'))
  })
  return removed
}

/** At the start of the app: what an error or a crash left over. Never of a phone that is paired; such a wish must not come true later either. */
export async function finishRemovals(io: Drops & { isPaired(id: string): boolean; isGone(id: string): boolean }): Promise<void> {
  // Asked for already; a second failure waits for the next start.
  for (const id of await io.purges.list())
    await (io.isPaired(id) ? io.purges.done(id) : io.isGone(id) ? dropNoted(id, io) : Promise.resolve()).catch((e) => console.error('Löschen der Handy-Analysen:', e))
}
