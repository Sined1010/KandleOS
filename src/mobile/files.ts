import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { readOrMissing, type Files } from './storeFile'

const at = { directory: Directory.Data }

// Metadata only: it answers even when reading the content failed.
const exists = (path: string) => () =>
  Filesystem.stat({ path, ...at }).then(
    () => true,
    () => false
  )

/** The app's private data folder (Android: /data/data/<app>/files). */
export const appFiles: Files = {
  read: (path) => readOrMissing(() => Filesystem.readFile({ path, ...at, encoding: Encoding.UTF8 }).then((r) => r.data as string), exists(path)),
  list: async (path) => (await readOrMissing(() => Filesystem.readdir({ path, ...at }).then((r) => r.files.map((x) => x.name)), exists(path))) ?? [],
  write: async (path, data) => {
    await Filesystem.writeFile({ path, data, ...at, encoding: Encoding.UTF8, recursive: true })
  },
  rename: async (from, to) => {
    // Not one step on Android: the plugin's library (ionfilesystem 1.1.1) deletes `to` and then renames. Killed between the
    // two, only the finished temp file is left: readers fall back to it, writeFileAtomic saves it before the next write.
    // The retry is for a platform that refuses to rename onto an existing file.
    try {
      await Filesystem.rename({ from, to, ...at, toDirectory: Directory.Data })
    } catch {
      await Filesystem.deleteFile({ path: to, ...at }).catch(() => {})
      await Filesystem.rename({ from, to, ...at, toDirectory: Directory.Data })
    }
  },
  remove: async (path) => {
    await Filesystem.deleteFile({ path, ...at })
  }
}
