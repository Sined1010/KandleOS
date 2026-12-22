import { useState } from 'react'
import type { BackupSummary } from '../../../shared/backup'
import { t } from '../../../shared/i18n'
import { MIN_PASSWORD } from '../../../shared/types'
import { ipcError } from '../lib/format'
import { importNotes } from '../lib/importNotes'
import { IS_MOBILE } from '../lib/platform'

const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'center' })
// The section sits inside the settings form: Enter in a password field must not save and close the settings.
const noEnter = (e: React.KeyboardEvent) => e.key === 'Enter' && e.preventDefault()
const input = 'w-full rounded-lg bg-bg px-2 py-1.5 text-sm outline-none ring-1 ring-line focus:ring-accent'
const size = IS_MOBILE ? 'min-h-11 rounded-lg px-4 py-2 text-sm' : 'rounded-lg px-3 py-1.5 text-xs'
const button = `${size} text-white ring-1 ring-line hover:bg-line disabled:opacity-40`

/**
 * Settings → Back up data: export to a file and import from one (main/backup.ts does the work, on the phone
 * mobile/backup.ts, there without API keys). `paired`: the phone is paired with a PC; the PC asks for its own phones.
 */
export default function BackupSection({ paired = false }: { paired?: boolean }) {
  const [withKeys, setWithKeys] = useState(false)
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [picked, setPicked] = useState<(BackupSummary & { paired: boolean }) | null>(null)
  const [keyPassword, setKeyPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')

  const passwordHint = !withKeys
    ? ''
    : password.length < MIN_PASSWORD
      ? t('Das Passwort muss mindestens {n} Zeichen haben.', { n: String(MIN_PASSWORD) })
      : password !== repeat
        ? t('Die Passwörter stimmen nicht überein.')
        : ''

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setStatus('')
    try {
      await fn()
    } catch (e) {
      setStatus(ipcError(e))
    } finally {
      setBusy(false)
    }
  }

  const exportData = () =>
    run(async () => {
      const saved = await window.api.backup.export(withKeys, withKeys ? password : '')
      if (!saved) return
      if (IS_MOBILE) return setStatus(t('Gespeichert'))
      const keys = !withKeys ? '' : saved.keys.length ? t('Enthaltene API-Keys: {names}.', { names: saved.keys.join(', ') }) : t('Keine API-Keys gefunden, die Datei enthält keine.')
      setStatus(`${t('Gespeichert: {path}', { path: saved.path })} ${keys}`)
      setPassword('')
      setRepeat('')
    })

  const pick = () =>
    run(async () => {
      setPicked(null)
      const summary = await window.api.backup.pick()
      if (!summary) return
      setKeyPassword('')
      setPicked({ ...summary, paired: IS_MOBILE ? paired : (await window.api.link.status()).devices.length > 0 })
    })

  // On success main reloads the window, which then starts with the imported data.
  const apply = () => run(() => window.api.backup.apply(keyPassword))

  const date = picked?.exportedAt ? new Date(picked.exportedAt).toLocaleString() : '?'

  return (
    <section aria-labelledby="backup-title">
      <h3 id="backup-title" className="settings-title settings-rule">
        {t('Daten sichern')}
      </h3>
      <p className="mb-2 text-xs leading-relaxed text-muted">
        {IS_MOBILE
          ? t('Watchlist, Zeichnungen, Chart-Stände, Alarme, Indikatoren, Chart-Tabs und Einstellungen als Datei sichern, z. B. für ein neues Handy. Die Datei passt auch am PC. API-Keys sind nicht enthalten.')
          : t('Watchlist, Zeichnungen, Chart-Stände, Alarme, Indikatoren, Chart-Tabs, Einstellungen, gespeicherte Analysen, das Prognose-Archiv und das Übungskonto als Datei sichern, z. B. für einen neuen Rechner.')}
      </p>
      {!IS_MOBILE && (
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={withKeys} onChange={(e) => setWithKeys(e.target.checked)} />
          {t('API-Keys mitexportieren (mit Passwort verschlüsselt)')}
        </label>
      )}
      {withKeys && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={noEnter}
            placeholder={t('Passwort (mind. 8 Zeichen)')}
            aria-label={t('Passwort (mind. 8 Zeichen)')}
            autoComplete="new-password"
            className={input}
          />
          <input
            type="password"
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
            onKeyDown={noEnter}
            placeholder={t('Passwort wiederholen')}
            aria-label={t('Passwort wiederholen')}
            autoComplete="new-password"
            className={input}
          />
        </div>
      )}
      {passwordHint && <p className="mt-1 text-xs text-muted">{passwordHint}</p>}
      <div className="mt-2 flex gap-2">
        <button type="button" onClick={exportData} disabled={busy || !!passwordHint} className={button}>
          {t('Exportieren …')}
        </button>
        <button type="button" onClick={pick} disabled={busy} className={button}>
          {t('Importieren …')}
        </button>
      </div>

      {picked && (
        // Below the buttons and, on the phone, often below the screen: brought into view as it appears.
        <div ref={intoView} className="mt-3 rounded-lg p-3 text-xs leading-relaxed text-slate-300 ring-1 ring-line">
          <p>
            {IS_MOBILE || picked.from === 'phone'
              ? t('Sicherung vom {date} (KandleOS {version}): {symbols} Werte in der Watchlist.', { date, version: picked.appVersion || '?', symbols: String(picked.symbols) })
              : t('Sicherung vom {date} (KandleOS {version}): {symbols} Werte in der Watchlist, {analyses} gespeicherte Analysen.', {
                  date,
                  version: picked.appVersion || '?',
                  symbols: String(picked.symbols),
                  analyses: String(picked.analyses)
                })}
          </p>
          {!IS_MOBILE && picked.hasKeys && (
            <>
              <p className="mt-2 text-muted">{t('Enthält verschlüsselte API-Keys. Passwort eingeben, um sie zu übernehmen, oder leer lassen.')}</p>
              <input
                type="password"
                value={keyPassword}
                onChange={(e) => setKeyPassword(e.target.value)}
                onKeyDown={noEnter}
                placeholder={t('Passwort für die API-Keys')}
                aria-label={t('Passwort für die API-Keys')}
                autoComplete="off"
                className={`${input} mt-1`}
              />
            </>
          )}
          {importNotes(picked.from, IS_MOBILE ? 'phone' : 'pc', picked.paired).map((note) => (
            <p key={note} className="mt-2 text-muted">
              {note}
            </p>
          ))}
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" onClick={() => setPicked(null)} disabled={busy} className={`${size} text-muted hover:bg-line hover:text-white disabled:opacity-40`}>
              {t('Abbrechen')}
            </button>
            <button type="button" onClick={apply} disabled={busy} className={`${size} bg-down text-white disabled:opacity-40`}>
              {t('Importieren')}
            </button>
          </div>
        </div>
      )}
      {status && (
        <p className="mt-2 break-all text-xs text-muted" role="status">
          {status}
        </p>
      )}
    </section>
  )
}
