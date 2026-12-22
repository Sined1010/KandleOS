import { msg, t } from '../../../shared/i18n'
import { planList, type ParsedList, type Reject } from '../../../shared/tvList'
import { IS_MOBILE } from '../lib/platform'
import { useStore } from '../store/useStore'

const WHY: Record<Reject, string> = {
  exchange: msg('Börse nicht bekannt'),
  euronext: msg('Börsenplatz nicht eindeutig'),
  perpetual: msg('Dauer-Kontrakt'),
  form: msg('Kein passendes Kürzel')
}
/** Refused entries shown one by one; a file of another kind may bring hundreds. */
const MAX_SHOWN = 50
/** New symbols named per folder, enough to see what kind of list it is (two lines). */
const MAX_NAMED = 40

const size = IS_MOBILE ? 'min-h-11 rounded-lg px-4 py-2 text-sm' : 'rounded-lg px-3 py-1.5 text-xs'
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'center' })

/** What a picked text list would add to the watchlist, and what of it is not recognized. Nothing changes before the button. */
export default function ListPreview({ name, list, onDone }: { name: string; list: ParsedList; onDone: (added: number) => void }) {
  const folders = useStore((s) => s.folders)
  const plan = planList(folders, list.sections)
  const add = plan.reduce((n, f) => n + f.add.length, 0)
  const have = plan.reduce((n, f) => n + f.have, 0)
  const more = list.rejected.length - MAX_SHOWN
  const apply = () => {
    useStore.getState().importWatchlist(list.sections)
    onDone(add)
  }
  const row = 'flex justify-between gap-3 py-0.5'
  return (
    <div ref={intoView} className="mt-3 rounded-lg p-3 text-xs leading-relaxed text-slate-300 ring-1 ring-line">
      <p className="break-all font-semibold text-white">{name}</p>
      <p className="mt-1">
        <span className="font-semibold text-white">{add === 1 ? t('{n} neuer Wert', { n: add }) : t('{n} neue Werte', { n: add })}</span>
        {have > 0 && `, ${t('{n} schon da', { n: have })}`}
      </p>
      <ul className="mt-1">
        {plan.map((f) => (
          <li key={f.name} className="py-0.5">
            <div className="flex justify-between gap-3">
              <span className="min-w-0 truncate">{f.name}</span>
              <span className="shrink-0 text-muted">
                {[t('{n} neu', { n: f.add.length }), f.isNew ? t('neuer Ordner') : f.have > 0 && t('{n} schon da', { n: f.have })].filter(Boolean).join(' · ')}
              </span>
            </div>
            {f.add.length > 0 && <p className="line-clamp-2 break-words text-muted">{f.add.slice(0, MAX_NAMED).join(', ')}</p>}
          </li>
        ))}
      </ul>
      {list.viaBinance > 0 && (
        <p className="mt-1 text-muted">
          {list.viaBinance === 1
            ? t('1 Krypto-Wert von einer anderen Börse: Kurse kommen von Binance.')
            : t('{n} Krypto-Werte von anderen Börsen: Kurse kommen von Binance.', { n: list.viaBinance })}
        </p>
      )}
      {list.rejected.length > 0 && (
        <div className="mt-2 border-t border-line pt-2">
          <p className="text-amber-300">
            {list.rejected.length === 1 ? t('1 Eintrag nicht erkannt') : t('{n} Einträge nicht erkannt', { n: list.rejected.length })}
          </p>
          <ul className="mt-1">
            {list.rejected.slice(0, MAX_SHOWN).map((r, i) => (
              <li key={i} className={row}>
                <span className="line-clamp-2 min-w-0 break-all font-mono text-white">{r.entry}</span>
                <span className="shrink-0 text-muted">{t(WHY[r.why])}</span>
              </li>
            ))}
          </ul>
          {more > 0 && <p className="text-muted">{t('und {n} weitere', { n: more })}</p>}
        </div>
      )}
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" onClick={() => onDone(0)} className={`${size} text-muted hover:bg-line hover:text-white`}>
          {add ? t('Abbrechen') : t('Schließen')}
        </button>
        {add > 0 && (
          <button type="button" onClick={apply} className={`${size} bg-brand text-white shadow-glow`}>
            {add === 1 ? t('{n} Wert übernehmen', { n: add }) : t('{n} Werte übernehmen', { n: add })}
          </button>
        )}
      </div>
    </div>
  )
}
