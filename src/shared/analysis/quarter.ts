// Quarterly review (Quartals-Rückblick): the newest quarter against the same quarter a year earlier, from the SEC figures
// of `quarterOf`. Long for the single method, short (at most nine facts) for the rating:
// revenue and earnings per share keep both quarters there, so the base of a change stays visible.
import { t } from '../i18n.ts'
import { isFinance, type Fundamentals } from '../sec/normalize.ts'
import type { QConcept, QValue, Quarter } from '../sec/quarter.ts'
import { isGap, type Gap } from './asof.ts'
import { names } from './balance.ts'
import { addFact, limitNote, readingText, type FactSheet, type Unit } from './facts.ts'
import { billionDigits, tellNotes } from './profile.ts'

type Part = { c: QConcept; x: QValue }
/** A figure of both quarters with the reported values it was made from; a string is the reason it cannot be had. */
type Pair = { value: number; prior: number; parts: Part[] }

/** `split`: a share split since the quarterly report. */
export function fillQuarter(s: FactSheet, f: Fundamentals, q: Quarter | Gap, o: { short?: boolean; reasons?: string[] | Gap; split?: boolean }): void {
  if (isGap(q)) { s.gaps.push(q); return }
  const short = !!o.short
  const finance = isFinance(f.sic)
  const source = t('SEC ({form} vom {filed})', { form: q.form, filed: q.filed })
  const derived = new Set<QConcept>()
  const gap = (what: string, reason: string): void => void s.gaps.push({ what, reason })
  const fact = (label: string, value: number, unit: Unit, parts: Part[], date: string, digits?: number): void => {
    if (!addFact(s, { label, value, unit, source, date, digits, currency: unit === 'price' ? f.currency : undefined })) return
    for (const p of parts) if (p.x.how === 'derived') derived.add(p.c)
  }

  const reason = (k: QConcept): string => t(q.missing[k] ?? 'nicht gemeldet')
  /** The values of the concepts, or why not: a missing revenue says so, any other hole names its components. */
  const need = (ks: QConcept[]): Part[] | string => {
    const lacking = ks.filter((k) => !q.values[k])
    if (!lacking.length) return ks.map((c) => ({ c, x: q.values[c]! }))
    if (lacking.includes('revenue')) return reason('revenue')
    return ks.length === 1 ? reason(ks[0]) : t('Bestandteil fehlt: {names}', { names: names(lacking) })
  }
  const one = (k: QConcept): Pair | string => {
    const r = need([k])
    return typeof r === 'string' ? r : { value: r[0].x.value, prior: r[0].x.prior, parts: r }
  }
  /** a minus b, only when both were read the same way (reported or subtracted). */
  const minus = (a: QConcept, b: QConcept): Pair | string => {
    const r = need([a, b])
    if (typeof r === 'string') return r
    if (r[0].x.how !== r[1].x.how) return t('Bestandteile unterschiedlich ermittelt')
    return { value: r[0].x.value - r[1].x.value, prior: r[0].x.prior - r[1].x.prior, parts: r }
  }
  /** Percent of revenue of one concept, or of the first minus the second; any missing component is named, as in the portrait. */
  const ofRevenue = (ks: [QConcept] | [QConcept, QConcept]): Pair | string => {
    const all: QConcept[] = [...new Set<QConcept>(['revenue', ...ks])]
    const lacking = all.filter((k) => !q.values[k])
    if (lacking.length) return t('Bestandteil fehlt: {names}', { names: names(lacking) })
    const n = ks[1] ? minus(ks[0], ks[1]) : one(ks[0])
    const r = need(['revenue'])
    if (typeof n === 'string' || typeof r === 'string') return typeof n === 'string' ? n : r as string
    if (r[0].x.value <= 0 || r[0].x.prior <= 0) return t('Kein Umsatz')
    return { value: (n.value / r[0].x.value) * 100, prior: (n.prior / r[0].x.prior) * 100, parts: [...n.parts, ...r.filter((x) => !n.parts.some((y) => y.c === x.c))] }
  }

  type Kind = 'money' | 'flow' | 'eps' | 'margin'  // flow: money whose change is a difference (can be negative)
  /** `values`: how many of the two quarters are shown (last quarter first). */
  const show = (label: string, p: Pair | string, kind: Kind, values: 0 | 1 | 2, change = true): void => {
    if (typeof p === 'string') return gap(label, p)
    const money = kind === 'money' || kind === 'flow'
    const scale = money ? 1e9 : 1
    const unit: Unit = kind === 'margin' ? 'pct' : kind === 'eps' ? 'price' : 'ratio'
    const name = money ? t('{label} (Mrd. {currency})', { label, currency: f.currency }) : label
    const digits = (v: number): number | undefined => (money ? billionDigits(v / scale) : undefined)
    if (values) fact(`${name}, ${t('letztes Quartal')}`, p.value / scale, unit, p.parts, q.end, digits(p.value))
    if (values > 1) fact(`${name}, ${t('Vorjahresquartal')}`, p.prior / scale, unit, p.parts, q.priorEnd, digits(p.prior))
    if (change) {
      if (kind === 'margin') fact(t('{label}, Veränderung gegenüber dem Vorjahresquartal (Prozentpunkte)', { label }), p.value - p.prior, 'ratio', p.parts, q.end)
      else if (kind === 'flow') fact(t('{label}, Veränderung gegenüber dem Vorjahresquartal (Mrd. {currency})', { label, currency: f.currency }), (p.value - p.prior) / scale, 'ratio', p.parts, q.end, digits(p.value - p.prior))
      else if (p.prior <= 0) gap(t('{label}, Veränderung', { label }), t('Vorjahreswert nicht positiv'))
      else fact(t('{label}, Veränderung gegenüber dem Vorjahresquartal', { label }), ((p.value - p.prior) / p.prior) * 100, 'pct', p.parts, q.end)
    }
    tellNotes(s, label, [{ when: '', parts: p.parts }])
  }

  const L = { gross: t('Rohmarge'), operating: t('Operative Marge'), net: t('Nettomarge'), fcf: t('Freier Cashflow'), cfo: names(['cfo']) }
  const full = short ? 0 : 2
  show(t('Umsatz'), one('revenue'), 'money', 2)
  if (finance) gap([...(short ? [] : [L.gross]), L.operating, ...(short ? [] : [L.fcf])].join(', '), t('nicht sinnvoll bei Finanzfirmen'))
  else {
    if (!short) show(L.gross, ofRevenue(q.values.grossProfit ? ['grossProfit'] : ['revenue', 'costOfRevenue']), 'margin', 2)
    show(L.operating, ofRevenue(['operatingIncome']), 'margin', short ? 1 : 2)
  }
  if (!short || finance) show(L.net, ofRevenue(['netIncome']), 'margin', short ? 1 : 2)
  show(names(['epsDiluted']), one('epsDiluted'), 'eps', 2)
  if (o.split) limitNote(s, t('Nach dem Quartalsbericht gab es einen Aktiensplit; der Gewinn je Aktie der beiden Quartale ist noch ohne ihn.'))
  if (!short || finance) show(L.cfo, one('cfo'), 'flow', full)
  if (!finance) show(L.fcf, minus('cfo', 'capex'), 'flow', full)

  if (o.reasons) {
    const title = t('Begründungen aus dem Lagebericht')
    if (isGap(o.reasons)) gap(title, o.reasons.reason)
    else if (o.reasons.length) {
      const max = short ? 1500 : 4000
      // Whole sentences while they fit; a first sentence over the cap is cut by readingText.
      let text = ''
      for (const x of o.reasons) { const next = text ? `${text} ${x}` : x; if (next.length > max) break; text = next }
      ;(s.reading ??= []).push({ title, text: readingText(text || o.reasons[0], max), source, date: q.filed })
    }
  }
  if (derived.size) s.notes.push(t('Aus aufgelaufenen Werten gerechnet (bis zum Quartal minus bis zum Quartal davor): {names}', { names: names([...derived]) }))
  if (q.days !== null && q.priorDays !== null && Math.abs(q.days - q.priorDays) > 3) s.notes.push(q.days > q.priorDays ? t('Das Quartal ist länger als das Vorjahresquartal') : t('Das Quartal ist kürzer als das Vorjahresquartal'))
}
