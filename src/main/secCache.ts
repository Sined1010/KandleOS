// The SEC answers cached as files (<userData>/sec/); no electron import, so tests can use a temp folder.
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SecCache } from '../data/sec/client.ts'
import { writeFileAtomic } from './atomicFile.ts'

/** Some 400 firms: a phone may ask for one after the other. */
const MAX_BYTES = 300 * 1024 * 1024

export function fileCache(dir: string, maxBytes = MAX_BYTES): SecCache {
  // The size of the folder, never too low: an answer written again counts twice until the next look.
  let bytes = Infinity
  /** Deletes the oldest answers above the limit; they are fetched again when needed. */
  async function tidy(): Promise<void> {
    if (bytes <= maxBytes) return
    // Written meanwhile counts on top.
    bytes = 0
    const files: { path: string; at: number; size: number }[] = []
    for (const f of await readdir(dir)) {
      const path = join(dir, f)
      const s = await stat(path).catch(() => null)
      if (s?.isFile()) files.push({ path, at: s.mtimeMs, size: s.size })
    }
    let kept = 0
    for (const f of files.sort((a, b) => b.at - a.at)) {
      if (kept + f.size > maxBytes) await rm(f.path, { force: true })
      else kept += f.size
    }
    bytes += kept
  }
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
      bytes += Buffer.byteLength(body)
      await tidy().catch(() => void (bytes = Infinity))
    }
  }
}
