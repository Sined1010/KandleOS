import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { MAX_BACKUP_BYTES } from '../shared/backup'
import { t } from '../shared/i18n'
import { KandleNative } from './native'

const CACHE = 'kandleos-backup.json'

/**
 * Android's "Save as" for a text. Only file names cross the bridge: Capacitor puts the arguments of a call that waits for
 * another screen into the app's saved state, where a big text would crash the app as the dialog opens.
 */
export async function saveAs(name: string, text: string, type?: 'text/plain'): Promise<boolean> {
  const at = { path: CACHE, directory: Directory.Cache }
  try {
    await Filesystem.writeFile({ ...at, data: text, encoding: Encoding.UTF8 })
    return (await KandleNative.saveFile({ cache: CACHE, name, type })).saved
  } finally {
    await Filesystem.deleteFile(at).catch(() => {})
  }
}

/** Text and name of the file the user picks; null when cancelled. No type filter: cloud folders often do not report JSON as such. */
export function pickText(): Promise<{ text: string; name: string } | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.oncancel = () => resolve(null)
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) return resolve(null)
      if (file.size > MAX_BACKUP_BYTES) return reject(new Error(t('Keine gültige KandleOS-Sicherung')))
      file.text().then((text) => resolve({ text, name: file.name }), reject)
    }
    input.click()
  })
}
