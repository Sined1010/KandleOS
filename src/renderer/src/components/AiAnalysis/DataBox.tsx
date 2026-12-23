import type { CoverageRow } from '../../../../shared/analysis/coverage'
import { t } from '../../../../shared/i18n'
import { fixed } from '../../lib/format'
import { IS_MOBILE } from '../../lib/platform'
import { PART } from './labels'

const LINK = 'font-semibold text-accent-soft hover:underline disabled:opacity-60 disabled:no-underline'

/** What the analysis can use: the full kinds of data side by side, each missing one with its reason and, on the PC, the way to it. */
export default function DataBox({ title, rows, pct, error, onLoad }: { title: string; rows: CoverageRow[]; /** The forecast model's download in percent; null while none runs from here. */ pct: number | null; error: string; onLoad(): void }) {
  if (!rows.length) return null
  const full = rows.filter((r) => r.state === 'full')
  const name = (r: CoverageRow) => (
    <>
      <span className="text-slate-300">{t(PART[r.part])}</span>
      {r.part === 'benchmark' && r.symbol && <span className="text-muted"> · {r.symbol}</span>}
    </>
  )
  return (
    <div className="rounded-lg bg-bg p-2 ring-1 ring-line">
      <p className="mb-1 flex items-baseline justify-between gap-2 font-semibold text-white">
        {title}
        <span className="font-normal text-muted">{t('{n} von {m}', { n: fixed(full.length, 0), m: fixed(rows.length, 0) })}</span>
      </p>
      <div className="grid grid-cols-2 gap-x-2.5">
        {full.map((r, i) => (
          <p key={i} className="leading-snug">
            <span className="text-up">✓</span> {name(r)}
          </p>
        ))}
      </div>
      {rows
        .filter((r) => r.state !== 'full')
        .map((r, i) => {
          const fix = IS_MOBILE ? undefined : r.fix
          return (
            <p key={i} className="mt-1 leading-snug">
              <span className="text-down-soft">–</span> {name(r)}
              {r.reason && <span className="text-muted"> · {fix === 'model' ? t('noch nicht geladen') : r.reason}</span>}
              {fix && ' · '}
              {fix === 'finnhub' && (
                <button
                  onClick={async () => {
                    // The settings lie outside the full-screen chart; leaving it first keeps the cursor in the field.
                    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {})
                    window.dispatchEvent(new CustomEvent('kandleos:settings', { detail: 'finnhub-key' }))
                  }}
                  className={LINK}
                  aria-label={t('Finnhub-Key eintragen')}
                >
                  {t('Eintragen')}
                </button>
              )}
              {fix === 'model' && (
                <button onClick={onLoad} disabled={pct !== null} className={LINK}>
                  {pct === null ? t('Laden (ca. 480 MB)') : t('Lade Modell {pct} %', { pct })}
                </button>
              )}
            </p>
          )
        })}
      {error && <p role="alert" className="mt-1 text-down">{error}</p>}
    </div>
  )
}
