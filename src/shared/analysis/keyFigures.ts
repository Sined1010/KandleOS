// Key figures (Kennzahlen) of the rating: the firm's own values in absolute terms next to the places among similar firms.
// The code computes every figure; a figure that is missing or unsafe is a gap with its reason, never a zero.
import { t } from '../i18n.ts'
import { atYear, isFinance, type Concept, type Fundamentals, type SecValue } from '../sec/normalize.ts'
import { isGap, type Daily, type Gap } from './asof.ts'
import { names, netDebtOf } from './balance.ts'
import { addFact, limitNote, type FactSheet, type Unit } from './facts.ts'
import { priceUnit, type MarketCap } from './marketCap.ts'
import { figuresOf, METRICS } from './peers.ts'
import { billionDigits, tellNotes } from './profile.ts'

/** `split`: a share split since the report that holds the earnings per share. */
export function fillKeyFigures(s: FactSheet, f: Fundamentals, cap: MarketCap | Gap, d: Daily, o: { adr: boolean; split?: boolean }): void {
  const y = f.yearEnds.at(-1)
  if (!y) { s.gaps.push({ what: t('Kennzahlen'), reason: t('Keine Jahreszahlen bei der SEC') }); return }
  const finance = isFinance(f.sic)
  const gap = (what: string, reason: string): void => void s.gaps.push({ what, reason })
  const x = (c: Concept): SecValue | null => atYear(f, c, y)
  const last = t('letztes Geschäftsjahr')
  const money = (label: string): string => `${t('{label} (Mrd. {currency})', { label, currency: f.currency })}, ${last}`
  const notes = s.notes.length
  /** `cs`: the reported values it was made from; a substitute or composed one is named in a note under `named`. */
  const put = (label: string, value: number, unit: Unit, cs: Concept[], o: { onCap?: boolean; billions?: boolean; currency?: string; named?: string } = {}): void => {
    const parts = cs.flatMap((c) => { const v = x(c); return v ? [{ c, x: v }] : [] })
    const { form, filed } = parts.map((p) => p.x).reduce((a, b) => (b.filed > a.filed ? b : a))
    tellNotes(s, o.named ?? label, [{ when: last, parts }])
    const sec = t('SEC ({form} vom {filed})', { form, filed })
    // A multiple moves with the price: its day is the one of the close.
    const c = o.onCap && !isGap(cap) ? cap : null
    const v = o.billions ? value / 1e9 : value
    addFact(s, { label, value: v, unit, source: c ? `${sec}; ${t('Börsenwert')} ${c.date}` : sec, date: c ? c.date : y, digits: o.billions ? billionDigits(v) : undefined, currency: o.currency })
  }
  const change = (label: string, now: number, before: number | undefined, parts: Concept[]): void => {
    const what = t('{label}, Veränderung zum Vorjahr', { label })
    if (before === undefined) gap(what, t('Kein früheres Jahr zum Vergleich'))
    else if (before <= 0) gap(what, t('Vorjahreswert nicht positiv'))
    else put(what, (now / before - 1) * 100, 'pct', parts, { named: label })
  }

  // Multiples on the market cap: one gap for all of them when there is no cap (ADR, no splits known).
  const fig = figuresOf(f, cap, d)
  const pe = t(METRICS.pe.label)
  const evSales = t(METRICS.evSales.label)
  const fcfYield = t('Cashflow-Rendite (freier Cashflow zum Börsenwert)')
  const capOk = !isGap(cap) && cap.currency === f.currency
  if (!capOk) gap([pe, ...(finance ? [] : [evSales, fcfYield])].join(', '), isGap(cap) ? cap.reason : t('Börsenwert in anderer Währung als die Berichte'))
  else {
    if (typeof fig.pe === 'number') {
      put(pe, fig.pe, 'ratio', ['netIncome'], { onCap: true })
      // Rounds 3/3b: readers divided the price by the EPS on the sheet and found another P/E. Not said where it is untrue
      // (average shares as the substitute count) or where price ÷ EPS is far off for another reason: a split or a large issue
      // after the report, a profit with outside shareholders' part, a price in another currency or in pence.
      // shares x EPS / profit is the P/E over price ÷ EPS (AAPL 0.99, JPM 0.93).
      const eps = x('epsDiluted')?.value
      const ni = x('netIncome')?.value
      if (!cap.approx && cap.factor === 1 && !cap.fx && priceUnit(d.currency).div === 1 && eps && ni && Math.abs((cap.shares * eps) / ni - 1) <= 0.1)
        limitNote(s, `${pe}: ${t('zählt die zuletzt gemeldeten Aktien, der Gewinn je Aktie dagegen den Jahresdurchschnitt (verwässert); Kurs geteilt durch Gewinn je Aktie kann deshalb abweichen')}`)
    } else gap(pe, fig.pe === 'negative' ? t('negativer Gewinn') : t('nicht gemeldet'))
    if (!finance) {
      if (typeof fig.evSales === 'number') put(evSales, fig.evSales, 'ratio', ['revenue', 'longTermDebt', 'shortTermDebt', 'cash', 'securities'], { onCap: true })
      else gap(evSales, fig.evSales === 'negative' ? t('negativer Wert') : t('Schulden oder Bargeld nicht gemeldet'))
    }
  }

  const rev = x('revenue')
  if (!rev) gap(t(METRICS.growth.label), t('nicht gemeldet'))
  else if (typeof fig.growth === 'number') put(t(METRICS.growth.label), fig.growth, 'pct', ['revenue'])
  else gap(t(METRICS.growth.label), rev.prior === undefined ? t('Kein früheres Jahr zum Vergleich') : t('Vorjahreswert nicht positiv'))

  const epsLabel = t('Gewinn je Aktie (verwässert)')
  const eps = x('epsDiluted')
  if (!eps) gap(epsLabel, t('nicht gemeldet'))
  else {
    put(`${epsLabel}, ${last}`, eps.value, 'price', ['epsDiluted'], { currency: f.currency, named: epsLabel })
    change(epsLabel, eps.value, eps.prior, ['epsDiluted'])
    if (o.adr) s.notes.push(t('{label}: gilt je Stammaktie, nicht je gehandeltem Papier (ADR)', { label: epsLabel }))
    if (o.split) limitNote(s, t('Nach dem Jahresbericht gab es einen Aktiensplit; der Gewinn je Aktie des Geschäftsjahres ist noch ohne ihn.'))
  }

  const fcfLabel = t('Freier Cashflow')
  const cashLabel = t('Bargeld und kurzfristige Wertpapiere')
  const debtLabel = t('Finanzschulden')
  const gross = t('Rohmarge')
  const ratio = t('Ausschüttung zu freiem Cashflow')
  // A bank's cash is its customers' money and its debt is its business (as the other blocks).
  if (finance) gap([gross, fcfLabel, fcfYield, ratio, evSales, cashLabel, debtLabel].join(', '), t('nicht sinnvoll bei Finanzfirmen'))
  else {
    const gp = x('grossProfit')
    const cost = x('costOfRevenue')
    const gpNow = gp ? gp.value : rev && cost ? rev.value - cost.value : null
    const gpBefore = gp ? gp.prior : cost?.prior !== undefined && rev?.prior !== undefined ? rev.prior - cost.prior : undefined
    if (!rev || rev.value <= 0 || gpNow === null) gap(gross, t('Bestandteil fehlt: {names}', { names: names(!rev ? ['revenue'] : ['grossProfit']) }))
    else {
      const parts: Concept[] = ['revenue', gp ? 'grossProfit' : 'costOfRevenue']
      put(`${gross}, ${last}`, (gpNow / rev.value) * 100, 'pct', parts, { named: gross })
      const what = t('{label}, Veränderung zum Vorjahr (Prozentpunkte)', { label: gross })
      if (gpBefore === undefined || rev.prior === undefined) gap(what, t('Kein früheres Jahr zum Vergleich'))
      else if (rev.prior <= 0) gap(what, t('Vorjahreswert nicht positiv'))
      else put(what, (gpNow / rev.value - gpBefore / rev.prior) * 100, 'ratio', parts, { named: gross })
    }
  }

  const cfo = x('cfo')
  const capex = x('capex')
  const fcf = !finance && cfo && capex ? cfo.value - capex.value : null
  const noFcf = t('Bestandteil fehlt: {names}', { names: names(!cfo ? ['cfo'] : ['capex']) })
  if (!finance) {
    if (fcf === null) gap([fcfLabel, ...(capOk ? [fcfYield] : [])].join(', '), noFcf)
    else {
      put(money(fcfLabel), fcf, 'ratio', ['cfo', 'capex'], { billions: true, named: fcfLabel })
      if (capOk) put(fcfYield, (fcf / (cap as MarketCap).value) * 100, 'pct', ['cfo', 'capex'], { onCap: true, named: fcfLabel })
    }
  }

  const payLabel = t('Ausschüttung an Aktionäre')
  const div = x('dividendsPaid')
  const buy = x('buybacks')
  if (!div && !buy) gap(payLabel, t('nicht gemeldet'))
  else {
    const paid = (div?.value ?? 0) + (buy?.value ?? 0)
    put(money(payLabel), paid, 'ratio', ['dividendsPaid', 'buybacks'], { billions: true, named: payLabel })
    // A firm that pays no dividend often reports no such line: the sum is then only what it did report, and says so.
    const missing: Concept[] = div ? (buy ? [] : ['buybacks']) : ['dividendsPaid']
    if (missing.length) limitNote(s, t('{label}: nicht gemeldet und nicht mitgezählt: {names}', { label: payLabel, names: names(missing) }))
    if (fcf !== null && fcf > 0) put(ratio, (paid / fcf) * 100, 'pct', ['dividendsPaid', 'buybacks', 'cfo', 'capex'], { named: payLabel })
    else if (!finance) gap(ratio, fcf === null ? noFcf : t('freier Cashflow nicht positiv'))
  }

  if (!finance) {
    const cash = x('cash')
    const sec = x('securities')
    // Net debt needs the cash too, so without it both are gaps.
    if (!cash) gap([cashLabel, debtLabel].join(', '), t('Bestandteil fehlt: {names}', { names: names(['cash']) }))
    else {
      const liquid = cash.value + (sec?.value ?? 0)
      put(money(cashLabel), liquid, 'ratio', ['cash', 'securities'], { billions: true, named: cashLabel })
      // Net debt knows which debt figures may be added (a long-term total that holds the current part).
      const net = netDebtOf(f, y)
      const ltd = x('longTermDebt')
      if (net === null) gap(debtLabel, t('Schulden nicht gemeldet'))
      else {
        put(money(debtLabel), net + liquid, 'ratio', ['longTermDebt', 'shortTermDebt'], { billions: true, named: debtLabel })
        // As the balance-sheet check: a LongTermDebt total may hold the current part, which may then count twice.
        if (ltd?.tag === 'LongTermDebt' && ltd.includesCurrent === undefined) limitNote(s, `${debtLabel}: ${t('ob der kurzfristige Teil enthalten ist, ist unklar')}`)
      }
    }
  }
  // The same substitute may stand under several figures: each note once.
  s.notes.splice(notes, Infinity, ...new Set(s.notes.slice(notes)))
}
