// The fact sheet (Faktenblatt): every number an analysis report may use, made by code, each with an id, its source
// and its date. The model only writes; a number in its text needs the id of a fact here (see numberCheck.ts).
import { fixed, formatPrice } from '../../renderer/src/lib/format.ts'
import { t } from '../i18n.ts'
import type { Gap } from './asof.ts'
import type { MethodId } from './coverage.ts'

export type Unit = 'price' | 'pct' | 'ratio' | 'count'

/** `value` is in display units (12.34 for 12.34 %); `text` is how it is shown, in the UI language. */
export interface Fact {
  id: number
  label: string
  value: number
  unit: Unit
  text: string
  source: string
  date: string
  /** A loss stored as a positive size (VaR 3,1 %): written with or without a minus, both are right. */
  signless?: boolean
}

/** `notes` are sentences without figures of their own (dates, pattern names, headlines). */
export interface FactSheet {
  method: MethodId
  symbols: string[]
  asOf: number
  lang: 'de' | 'en'
  facts: Fact[]
  notes: string[]
  gaps: Gap[]
}

export const newSheet = (method: MethodId, symbols: string[], asOf: number, lang: 'de' | 'en'): FactSheet => ({
  method,
  symbols,
  asOf,
  lang,
  facts: [],
  notes: [],
  gaps: []
})

const DIGITS: Record<Unit, number> = { price: 2, pct: 2, ratio: 2, count: 0 }

function show(value: number, unit: Unit, digits: number, currency?: string): string {
  if (unit === 'price') return formatPrice(value) + (currency ? ' ' + currency : '')
  if (unit === 'pct') return `${fixed(value, digits)} %`
  return fixed(value, digits)
}

/** Adds a fact; a missing or non-finite value becomes a gap instead, so no NaN or Infinity reaches a report. */
export function addFact(
  sheet: FactSheet,
  f: { label: string; value: number | null | undefined; unit: Unit; source: string; date: string; digits?: number; currency?: string; signless?: boolean }
): Fact | null {
  if (typeof f.value !== 'number' || !Number.isFinite(f.value)) {
    sheet.gaps.push({ what: f.label, reason: t('nicht berechenbar') })
    return null
  }
  const fact: Fact = {
    id: sheet.facts.length + 1,
    label: f.label,
    value: f.value,
    unit: f.unit,
    text: show(f.value, f.unit, f.digits ?? DIGITS[f.unit], f.currency),
    source: f.source,
    date: f.date,
    ...(f.signless && { signless: true })
  }
  sheet.facts.push(fact)
  return fact
}

/** The sheet as the model reads it: one line per fact, then notes, then what is missing. */
export function sheetBlock(sheet: FactSheet): string {
  return [
    ...sheet.facts.map((f) => `[${f.id}] ${f.label}: ${f.text} (${f.source}, ${f.date})`),
    ...(sheet.notes.length ? ['', ...sheet.notes.map((n) => '- ' + n)] : []),
    ...(sheet.gaps.length ? ['', ...sheet.gaps.map((g) => `${t('Fehlt')}: ${g.what} – ${g.reason}`)] : [])
  ].join('\n')
}

/** The list of sources under a report, made by code (never by the model). */
export const sourceList = (sheet: FactSheet): string =>
  [`### ${t('Quellen')}`, '', ...sheet.facts.map((f) => `- [${f.id}] ${f.label}: ${f.text} – ${f.source}, ${t('Stand {date}', { date: f.date })}`)].join('\n')
