// The decision book on disk (userData/decisions/<kind>): book.jsonl, one line per entry, result, give-up and lesson,
// only ever appended to, except when the user deletes what came from a phone. The logic lives in
// shared/analysis/bookStore.ts. No electron import, so the tests can point it at a temporary folder.
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bookOn, type BookIo } from '../shared/analysis/bookStore.ts'
import { writeFileAtomic } from './atomicFile.ts'

export type { Book, PcBook } from '../shared/analysis/bookStore.ts'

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
    },
    replace: (text) => writeFileAtomic(file, text)
  }
}

export const createBook = (dir: string) => bookOn(nodeIo(dir))
