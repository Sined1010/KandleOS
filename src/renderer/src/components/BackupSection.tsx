import { useState } from 'react'
import { MAX_BACKUP_BYTES, PHONE_BACKUP_BYTES, type BackupSummary } from '../../../shared/backup'
import { t } from '../../../shared/i18n'
import { listName, listText, parseList, type ParsedList } from '../../../shared/tvList'
import { MIN_PASSWORD } from '../../../shared/types'
import { ipcError } from '../lib/format'
import { importNotes } from '../lib/importNotes'
import { IS_MOBILE } from '../lib/platform'
import { useStore } from '../store/useStore'
import ListPreview from './ListPreview'

const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'center' })
// The section sits inside the settings form: Enter in a password field must not save and close the settings.
const noEnter = (e: React.KeyboardEvent) => e.key === 'Enter' && e.preventDefault()
const input = 'w-full rounded-lg bg-bg px-2 py-1.5 text-sm outline-none ring-1 ring-line focus:ring-accent'
const size = IS_MOBILE ? 'min-h-11 rounded-lg px-4 py-2 text-sm' : 'rounded-lg px-3 py-1.5 text-xs'
const button = `${size} text-white ring-1 ring-line hover:bg-line disabled:opacity-40`

/**
 * Settings → Back up data: export to a file and import from one (main/backup.ts does the work, on the phone
 * mobile/backup.ts, there without API keys), or only the watchlist as a text list (shared/tvList.ts). `paired`: the phone is paired with a PC; the PC asks for its own phones.
 */
export default function BackupSection({ paired = false }: { paired?: boolean }) {
  const [onlyList, setOnlyList] = useState(false)
  const [list, setList] = useState<{ name: string; parsed: ParsedList } | null>(null)
  const empty = useStore((s) => !s.folders.some((f) => f.symbols.length))
  const [withKeys, setWithKeys] = useState(false)
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [picked, setPicked] = useState<(BackupSummary & { paired: boolean }) | null>(null)
  const [keyPassword, setKeyPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  // What an export had to leave out: must not pass for a plain "saved".
  const [missing, setMissing] = useState('')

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
    setMissing('')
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
      const mb = (IS_MOBILE ? PHONE_BACKUP_BYTES : MAX_BACKUP_BYTES) / 1024 / 1024
      const left = !saved.left
        ? ''
        : saved.left === 1
          ? t('1 ältere Analyse passte nicht mehr in die Datei (Grenze {mb} MB).', { mb })
          : t('{n} ältere Analysen passten nicht mehr in die Datei (Grenze {mb} MB).', { n: saved.left, mb })
      setMissing([left, ...saved.notes].filter(Boolean).join(' '))
      if (IS_MOBILE) return setStatus(t('Gespeichert'))
      const keys = !withKeys ? '' : saved.keys.length ? t('Enthaltene API-Keys: {names}.', { names: saved.keys.join(', ') }) : t('Keine API-Keys gefunden, die Datei enthält keine.')
      setStatus(`${t('Gespeichert: {path}', { path: saved.path })} ${keys}`)
      setPassword('')
      setRepeat('')
    })

  const exportList = () =>
    run(async () => {
      const saved = await window.api.backup.exportList(listText(useStore.getState().folders), listName(new Date().toISOString().slice(0, 10)))
      if (saved) setStatus(IS_MOBILE ? t('Gespeichert') : t('Gespeichert: {path}', { path: saved }))
    })

  const show = (listOnly: boolean) => {
    setOnlyList(listOnly)
    setPicked(null)
    setList(null)
    setStatus('')
    setMissing('')
  }

  // Either kind of file may be picked in either view; the view follows the file, so its text fits what is shown.
  const pick = () =>
    run(async () => {
      setPicked(null)
      setList(null)
      const summary = await window.api.backup.pick()
      if (!summary) return
      if ('list' in summary) {
        const parsed = parseList(summary.list, summary.name)
        setOnlyList(true)
        return setList({ name: summary.name, parsed })
      }
      setOnlyList(false)
      setKeyPassword('')
      setPicked({ ...summary, paired: IS_MOBILE ? paired : (await window.api.link.status()).devices.length > 0 })
    })

  // On success main reloads the window, which then starts with the imported data.
  const apply = () => run(() => window.api.backup.apply(keyPassword))

  const date = picked?.exportedAt ? new Date(picked.exportedAt).toLocaleString() : '?'

  return (
    <section aria-labelledby="backup-title">
      <div className="settings-rule mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 id="backup-title" className="text-sm font-semibold text-white">
          {t('Daten sichern')}
        </h3>
        <div className="flex rounded-lg bg-bg p-0.5 ring-1 ring-line" role="group" aria-labelledby="backup-title">
          {[false, true].map((v) => (
            <button
              key={String(v)}
              type="button"
              onClick={() => show(v)}
              disabled={busy}
              aria-pressed={onlyList === v}
              className={`rounded-md ${IS_MOBILE ? 'min-h-11 px-3 text-sm' : 'px-2 py-0.5 text-xs'} ${onlyList === v ? 'bg-brand text-white shadow-glow' : 'text-muted hover:text-white'}`}
            >
              {v ? t('Nur Watchlist') : t('Alles')}
            </button>
          ))}
        </div>
      </div>
      <p className="mb-2 text-xs leading-relaxed text-muted">
        {onlyList
          ? t('Die Werte deiner Watchlist als Textdatei (.txt). Liest auch Listen von TradingView. Beim Importieren kommen Werte nur dazu, nichts wird ersetzt.')
          : IS_MOBILE
            ? t('Watchlist, Zeichnungen, Chart-Stände, Alarme, Indikatoren, Chart-Tabs, Einstellungen, KI-Analysen und das Entscheidungs-Buch als Datei sichern, z. B. für ein neues Handy. Die Datei passt auch am PC. API-Keys sind nicht enthalten.')
            : t('Watchlist, Zeichnungen, Chart-Stände, Alarme, Indikatoren, Chart-Tabs, Einstellungen, gespeicherte Analysen, das Prognose-Archiv und das Übungskonto als Datei sichern, z. B. für einen neuen Rechner.')}
      </p>
      {!IS_MOBILE && !onlyList && (
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={withKeys} onChange={(e) => setWithKeys(e.target.checked)} />
          {t('API-Keys mitexportieren (mit Passwort verschlüsselt)')}
        </label>
      )}
      {withKeys && !onlyList && (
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
      {passwordHint && !onlyList && <p className="mt-1 text-xs text-muted">{passwordHint}</p>}
      <div className="mt-2 flex gap-2">
        <button type="button" onClick={onlyList ? exportList : exportData} disabled={busy || (onlyList ? empty : !!passwordHint)} className={button}>
          {t('Exportieren …')}
        </button>
        <button type="button" onClick={pick} disabled={busy} className={button}>
          {t('Importieren …')}
        </button>
      </div>

      {list && (
        <ListPreview
          name={list.name}
          list={list.parsed}
          onDone={(added) => {
            setList(null)
            if (added) setStatus(added === 1 ? t('{n} Wert übernommen', { n: added }) : t('{n} Werte übernommen', { n: added }))
          }}
        />
      )}
      {picked && (
        // Below the buttons and, on the phone, often below the screen: brought into view as it appears.
        <div ref={intoView} className="mt-3 rounded-lg p-3 text-xs leading-relaxed text-slate-300 ring-1 ring-line">
          <p>
            {!IS_MOBILE && picked.from === 'phone'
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
          {missing && <span className="mt-1 block break-normal text-amber-200">{missing}</span>}
        </p>
      )}
    </section>
  )
}
