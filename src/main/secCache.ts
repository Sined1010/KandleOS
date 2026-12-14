// The SEC answers cached as files (<userData>/sec/); no electron import, so tests can use a temp folder.
import { mkdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SecCache } from '../data/sec/client.ts'
import { writeFileAtomic } from './atomicFile.ts'

export function fileCache(dir: string): SecCache {
  return {
    async read(key) {
      try {
        const file = join(dir, `${key}.json`)
        return { savedAt: (await stat(file)).mtimeMs, body: await readFile(file, 'utf8') }
      } catch {
        return null
      }
    },
    async write(key, body) {
      await mkdir(dir, { recursive: true })
      await writeFileAtomic(join(dir, `${key}.json`), body)
    }
  }
}
