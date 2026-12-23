// The decision book on disk (userData/decisions/<kind>): book.jsonl, one line per entry, result, give-up and lesson,
// only ever appended to, except when the user deletes what came from a phone. The logic lives in
// shared/analysis/bookStore.ts. Beside it the tries for its lessons. No electron import, so the tests can point it at a temporary folder.
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bookOn, type BookIo } from '../shared/analysis/bookStore.ts'
import { lessonTries } from '../shared/analysis/lessons.ts'
import { writeFileAtomic } from './atomicFile.ts'

export type { Book, PcBook } from '../shared/analysis/bookStore.ts'

/** Only a missing file is empty; a locked or unreadable one fails (and is retried) instead of looking empty. */
const readText = (file: string): Promise<string> =>
  readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return ''
    throw e
  })

function nodeIo(dir: string): BookIo {
  const file = join(dir, 'book.jsonl')
  return {
    read: () => readText(file),
    append: async (text) => {
      await mkdir(dir, { recursive: true })
      await appendFile(file, text, 'utf8')
    },
    replace: (text) => writeFileAtomic(file, text)
  }
}

export const createBook = (dir: string) => bookOn(nodeIo(dir))

export const lessonTriesFile = (file: string) =>
  lessonTries({
    read: async () => {
      const text = await readText(file)
      try {
        return JSON.parse(text)
      } catch {
        return null
      }
    },
    write: (v) => writeFileAtomic(file, JSON.stringify(v))
  })
