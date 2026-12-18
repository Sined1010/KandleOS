// Risk factors of the newest annual report against the prior year, on the fact sheet: counts as facts, headings and
// new texts as framed excerpts (foreign text, never in `notes`).
import type { FiledRisks, SecRisks } from '../../data/sec/filing.ts'
import { t } from '../i18n.ts'
import { compareRisks, groupTitle } from '../sec/filingText.ts'
import { isGap, type Gap } from './asof.ts'
import { addFact, readingText, type FactSheet } from './facts.ts'

const LONG_MAX = 12_000
const SHORT_MAX = 2_500

export function fillFiling(s: FactSheet, r: SecRisks | Gap, o: { short?: boolean }): void {
  if (isGap(r)) { s.gaps.push(r); return }
  const { old } = r
  const now = { ...r.now, items: r.now.items.filter((x) => !groupTitle(x.head)) }
  const what = t('Risiken im Jahresbericht')
  const src = (f: FiledRisks): string => t('SEC ({form} vom {filed})', { form: f.form, filed: f.filed })
  const fact = (label: string, value: number, f: FiledRisks): void => void addFact(s, { label, value, unit: 'count', source: src(f), date: f.filed })
  const excerpt = (title: string, text: string): void => void (s.reading ??= []).push({ title, text, source: src(now), date: now.filed })
  fact(what, now.items.length, now)
  if (isGap(old)) { s.gaps.push(old); if (!o.short) excerpt(t('Risiken im Jahresbericht (Überschriften)'), readingText(now.items.map((x, i) => `R${i + 1}. ${x.head}`).join('; '), LONG_MAX)); return }
  const d = compareRisks(now.items, old.items)
  fact(t('davon neu'), d.added.length, now)
  fact(t('gestrichen'), d.dropped.length, old)
  fact(t('umformuliert'), d.reworded.length, now)
  const isNew = new Set(d.added.map((x) => x.head)), isReworded = new Set(d.reworded.map((x) => x[1]))
  const gone = d.dropped.length ? readingText(`${t('Gestrichen:')} ${d.dropped.join('; ')}`, LONG_MAX) : ''
  if (o.short) {
    const text = [...d.added.map((x) => `${t('neu')}: ${x.head}`), gone].filter(Boolean).join(' ')
    if (text) excerpt(t('Risiken im Jahresbericht: neu und gestrichen'), readingText(text, SHORT_MAX))
    return
  }
  // The dropped part is never cut; the list gives way.
  const room = LONG_MAX - gone.length - 1
  const rows = now.items.map((x, i) => `R${i + 1}. ${x.head}${isNew.has(x.head) ? ` (${t('neu')})` : isReworded.has(x.head) ? ` (${t('umformuliert')})` : ''}`).join('; ')
  const heads = readingText([room > 20 ? readingText(rows, room) : '', gone].filter(Boolean).join(' '), LONG_MAX)
  excerpt(t('Risiken im Jahresbericht (Überschriften)'), heads)
  const left = LONG_MAX - heads.length
  if (d.added.length && left > 20) excerpt(t('Neue Risiken (Text)'), readingText(d.added.map((x) => `${x.head}: ${x.body.trim()}`).join(' '), left))
}
