import { Fragment, useEffect, useRef, useState } from 'react'
import type { Why } from '../../../../main/phoneImport'
import { canGiveUp, FUNDAMENTALS_KEY, givesUpAll, horizonsOf, isLate, type BookEntry, type BookKind, type BookView, type H } from '../../../../shared/analysis/book'
import { RATING_LABEL } from '../../../../shared/analysis/rating'
import { directionSummary, inDirections, inRatings, phoneShare, type Direction } from '../../../../shared/analysis/simple'
import { locale, msg, t } from '../../../../shared/i18n'
import { ask } from '../../../../mobile/MessageBox'
import { useAiRoute } from '../../../../mobile/aiRoute'
import { fixed, formatChange, ipcError } from '../../lib/format'
import { useAiChanges } from '../../lib/aiChanges'
import { usePcStatus } from '../../lib/pcStatus'
import { IS_MOBILE } from '../../lib/platform'
import { basisText } from './labels'

const KINDS: [BookKind, string][] = [
  ['live', msg('Live')],
  ['replay', msg('Replay')],
  ['test', msg('Test')]
]
const DIRECTION: Record<Direction, string> = { up: msg('eher steigend'), flat: msg('keine klare Richtung'), down: msg('eher fallend') }
/** Why the PC did not take an entry of the phone. */
const REFUSED: Record<Why, string> = {
  size: msg('zu groß'),
  format: msg('nicht lesbar für diese PC-App'),
  provider: msg('Anbieter am PC unbekannt'),
  clock: msg('Uhr des Handys geht vor'),
  time: msg('Zeiten passen nicht'),
  full: msg('Speicher am PC voll'),
  noRun: msg('Analyse dazu fehlt')
}
const TAP = IS_MOBILE ? 'min-h-11 ' : ''
const TAB = (on: boolean) => `rounded-md px-2 py-1 ${TAP}${on ? 'bg-accent/14 text-accent-soft' : 'text-muted hover:bg-line hover:text-white'}`
const GHOST = `rounded-md px-2 py-1 ${TAP}text-muted ring-1 ring-line hover:bg-line hover:text-white disabled:opacity-50`

/** Count 0 shows a dash, never a 0 %. */
const avg = (v: number | null, n: number) => (v !== null && n > 0 ? formatChange(v) : '–')
const count = (n: number) => (n > 0 ? ` (${fixed(n, 0)})` : '')

/** „3 Einträge hat der PC nicht übernommen, sie zählen nicht mit: zu groß (2), Speicher am PC voll (1)“; one reason needs no number. */
function refusedText(refused: { why: string; n: number }[]): string {
  const all = refused.reduce((sum, r) => sum + r.n, 0)
  const what = all === 1 ? t('1 Eintrag hat der PC nicht übernommen, er zählt nicht mit') : t('{n} Einträge hat der PC nicht übernommen, sie zählen nicht mit', { n: fixed(all, 0) })
  return `${what}: ${refused.map((r) => t(REFUSED[r.why as Why]) + (refused.length > 1 ? count(r.n) : '')).join(', ')}`
}

/** The decision book: the direction table, the table by basis and rating, then the entries, newest first. */
export default function Book({ running, onLive }: { running: boolean; /** Each state of the live book shown here. */ onLive(b: BookView): void }) {
  const [kind, setKind] = useState<BookKind>('live')
  const [book, setBook] = useState<BookView | null>(null)
  const [error, setError] = useState('')
  const req = useRef(0)
  // The phone's book holds the paired PC's entries: a flip of the way or another PC reloads it.
  const route = useAiRoute((s) => s.route)
  const pcId = usePcStatus((s) => s.pcId)
  const changes = useAiChanges()

  // Shows the book as it is on disk, then settles due entries in the background; only the newest request may set it.
  const read = (k: BookKind, n: number, settle: boolean) => {
    setError('')
    const show = (b: BookView) => {
      setBook(b)
      if (k === 'live') onLive(b)
    }
    window.api.analysis.book(k).then(
      (b) => {
        if (n !== req.current) return
        show(b)
        // A failed settling keeps the book shown.
        if (settle) window.api.analysis.settle(k).then((s) => n === req.current && show(s), () => {})
      },
      (e) => n === req.current && setError(ipcError(e))
    )
  }
  const load = (k: BookKind, settle: boolean) => {
    if (k !== kind) setBook(null)
    setKind(k)
    read(k, ++req.current, settle)
  }
  // Another PC's entries must not stay under an error.
  useEffect(() => setBook(null), [pcId])
  // A run settles the book itself (and adds to it): no settling of our own meanwhile, a reload after it.
  useEffect(() => load(kind, !running), [running, route, pcId]) // eslint-disable-line react-hooks/exhaustive-deps -- reloads on start and end of a run
  // What a phone handed over is only read: it has the PC settle it, which is a change again. No new request, or the result of a
  // settling still going on would be dropped.
  useEffect(() => {
    if (changes) read(kind, req.current, false)
  }, [changes]) // eslint-disable-line react-hooks/exhaustive-deps -- a new kind is read by load

  const giveUp = async (e: BookEntry) => {
    const text = givesUpAll(e, openOf(e), Date.now() / 1000)
      ? t('Eintrag aufgeben? Er wird dann nie abgerechnet.')
      : t('Abgelaufene Fristen aufgeben? Sie werden dann nie abgerechnet. Spätere Fristen werden weiter abgerechnet.')
    if (!(await ask(text, t('Aufgeben')))) return
    try {
      await window.api.analysis.giveUp(kind, e.id)
    } catch (e) {
      setError(ipcError(e))
      return
    }
    load(kind, false)
  }

  const settled = (id: string, h: H) => book?.settled.find((x) => x.id === id && x.h === h)
  const dropped = (id: string, h: H) => book?.dropped.find((d) => d.id === id && d.h === h)
  const open = (id: string, h: H) => !settled(id, h) && !dropped(id, h)
  const openOf = (e: BookEntry) => horizonsOf(e).filter((h) => open(e.id, h))
  const now = Date.now() / 1000
  const result = (id: string, h: H) => {
    const s = settled(id, h)
    if (s) return s.excess !== null ? t('Überrendite {v}', { v: formatChange(s.excess) }) : `${formatChange(s.ret)} ${t('ohne Index')}`
    const d = dropped(id, h)
    return d ? (d.manual ? t('von Hand aufgegeben') : t('nicht abrechenbar')) : t('offen')
  }
  // Only on the PC: a phone does not name itself.
  const origin = (e: BookEntry) => (IS_MOBILE || !e.from ? '' : ` · ${isLate(e) ? t('vom Handy, nachgereicht (zählt nicht mit)') : t('vom Handy')}`)
  const byPhone = (e: BookEntry) => {
    const hs = IS_MOBILE ? [] : horizonsOf(e).filter((h) => settled(e.id, h)?.by)
    return hs.length > 0 && ` · ${t('vom Handy berechnet')} (${t('{h} Tage', { h: hs.map((h) => fixed(h, 0)).join(', ') })})`
  }
  const share = (counts: typeof inRatings) => {
    const s = book && !IS_MOBILE && phoneShare(book, counts)
    return s && <p className="text-[11px] text-muted">{s}</p>
  }
  const dirs = book ? directionSummary(book) : []
  // The company data group has 60 and 120 days too: their columns only when it is there.
  const long = !!book?.rows.some((r) => r.basis === FUNDAMENTALS_KEY)

  return (
    <div>
      <div className="flex items-center gap-1" role="radiogroup" aria-label={t('Entscheidungs-Buch')}>
        {KINDS.map(([k, label]) => (
          <button key={k} role="radio" aria-checked={kind === k} onClick={() => load(k, !running)} className={TAB(kind === k)}>
            {t(label)}
          </button>
        ))}
        <button onClick={() => load(kind, !running)} className={`ml-auto ${GHOST}`}>
          {t('Aktualisieren')}
        </button>
      </div>
      {error && <p className="mt-2 whitespace-pre-wrap text-down">{error}</p>}
      {book?.noPc && <p className="mt-2 text-muted">{t('Einträge vom PC fehlen noch')}</p>}
      {book?.refused && <p className="mt-2 text-muted">{refusedText(book.refused)}</p>}
      {book && !book.noPc && !book.refused && book.entries.length === 0 && <p className="mt-2 text-muted">{t('Noch keine Einträge')}</p>}
      {book && book.entries.length > 0 && (
        <div className="mt-2 space-y-2">
          {dirs.length > 0 && (
            <div className="overflow-x-auto">
              <p className="text-[11px] text-muted">{t('{h} Tage', { h: fixed(20, 0) })}</p>
              {share(inDirections)}
              <table className="w-full whitespace-nowrap text-left text-[11px] [&_td]:pr-3 [&_th]:pr-3">
                <thead className="text-muted">
                  <tr>
                    <th className="font-normal">{t('Richtung')}</th>
                    <th className="font-normal">{t('Ø Rendite')}</th>
                    <th className="font-normal">{t('Ø Überrendite')}</th>
                    <th className="font-normal">{t('Anzahl')}</th>
                  </tr>
                </thead>
                <tbody>
                  {dirs.map((d) => (
                    <tr key={d.dir} className="text-slate-300">
                      <td>{t(DIRECTION[d.dir])}</td>
                      <td>{formatChange(d.ret)}</td>
                      <td>
                        {avg(d.excess, d.nExcess)}
                        {count(d.nExcess)}
                      </td>
                      <td>{fixed(d.n, 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {book.rows.length > 0 && (
            <div className="overflow-x-auto">
              {share(inRatings)}
              <table className="w-full whitespace-nowrap text-left text-[11px] [&_td]:pr-2 [&_th]:pr-2 [&_th]:whitespace-normal">
                <thead className="text-muted">
                  <tr>
                    <th rowSpan={2} className="align-bottom font-normal">
                      {t('Bewertung')}
                    </th>
                    <th colSpan={long ? 4 : 2} className="font-normal">
                      {t('Ø Überrendite')}
                    </th>
                    <th className="font-normal">{t('Ø Rendite')}</th>
                  </tr>
                  <tr>
                    <th className="font-normal">{t('{h} T.', { h: fixed(5, 0) })}</th>
                    <th className="font-normal">{t('{h} T.', { h: fixed(20, 0) })}</th>
                    {long && <th className="font-normal">{t('{h} T.', { h: fixed(60, 0) })}</th>}
                    {long && <th className="font-normal">{t('{h} T.', { h: fixed(120, 0) })}</th>}
                    <th className="font-normal">{t('{h} T. ohne Index', { h: fixed(20, 0) })}</th>
                  </tr>
                </thead>
                <tbody>
                  {book.rows.map((r, i) => (
                    <Fragment key={i}>
                      {/* Rows come sorted by basis: its label once, full width, above its ratings. */}
                      {r.basis !== book.rows[i - 1]?.basis && (
                        <tr>
                          <td colSpan={long ? 6 : 4} className="whitespace-normal break-words pt-1.5 text-muted">
                            {basisText(r.basis)}
                          </td>
                        </tr>
                      )}
                      <tr className="text-slate-300">
                        <td>{RATING_LABEL[r.rating]()}</td>
                        <td>
                          {avg(r.excess5, r.n5)}
                          {count(r.n5)}
                        </td>
                        <td>
                          {avg(r.excess20, r.n20)}
                          {count(r.n20)}
                        </td>
                        {long && (r.basis === FUNDAMENTALS_KEY ? (
                          <>
                            <td>
                              {avg(r.excess60, r.n60)}
                              {count(r.n60)}
                            </td>
                            <td>
                              {avg(r.excess120, r.n120)}
                              {count(r.n120)}
                            </td>
                          </>
                        ) : (
                          <>
                            <td />
                            <td />
                          </>
                        ))}
                        <td>
                          {avg(r.abs20, r.nAbs20)}
                          {count(r.nAbs20)}
                        </td>
                      </tr>
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <ul className="space-y-1.5">
            {[...book.entries]
              .sort((a, b) => b.decidedAt - a.decidedAt)
              .slice(0, 50)
              .map((e) => (
                <li key={e.id} className="leading-snug">
                  <span className="text-slate-300">
                    {new Date(e.decidedAt).toLocaleDateString(locale())} · {e.symbol} · {RATING_LABEL[e.rating]()}
                    {e.basis.version === 1 && ` · ${t('v1 (gegen den Markt)')}`}
                  </span>
                  <span className="text-muted">
                    {origin(e)}{' '}
                    {horizonsOf(e)
                      .map((h) => `· ${t('{h} Tage', { h: fixed(h, 0) })}: ${result(e.id, h)}`)
                      .join(' ')}
                    {byPhone(e)}
                  </span>
                  {canGiveUp(e, openOf(e), now) && (
                    <button onClick={() => void giveUp(e)} disabled={running} className={`ml-1.5 ${GHOST} py-0 text-[11px]`}>
                      {t('Eintrag aufgeben')}
                    </button>
                  )}
                  {book.noSource?.includes(e.id) && <span className="ml-1.5 text-[11px] text-muted">{IS_MOBILE ? t('Kursquelle nicht mehr vorhanden') : t('Kursquelle am PC nicht vorhanden')}</span>}
                  {book.lessons[e.id]?.text && <p className="text-[11px] text-muted">{book.lessons[e.id].text}</p>}
                </li>
              ))}
          </ul>
        </div>
      )}
    </div>
  )
}
