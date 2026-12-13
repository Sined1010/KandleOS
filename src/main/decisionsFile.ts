// The decision book on disk (userData/decisions/<kind>): book.jsonl, one line per entry, result, give-up and lesson,
// only ever appended to. The logic lives in shared/analysis/bookStore.ts. No electron import, so the tests can point it
// at a temporary folder.
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bookOn, type BookIo } from '../shared/analysis/bookStore.ts'

export type { Book } from '../shared/analysis/bookStore.ts'

function nodeIo(dir: string): BookIo {
  const file = join(dir, 'book.jsonl')
  return {
    // Only a missing file is an empty book; a locked or unreadable one fails (and is retried) instead of looking empty.
    read: () =>
      readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return ''
        throw e
      }),
    append: async (text) => {
      await mkdir(dir, { recursive: true })
      await appendFile(file, text, 'utf8')
    }
  }
}

export const createBook = (dir: string) => bookOn(nodeIo(dir))
