// Dev-only bench (plan 2-1, task 4): runs the SEC normalizer over the firms in sec-bench-firms.json and prints
// which concepts are found. Usage: node --experimental-strip-types scripts/sec-bench.mjs --cache <dir> [--out <file>] [--tags <regex>]
// --reference (task 6, steps 5 and 6) also asks Yahoo for 5 years of daily prices and splits of every non-finance firm and SPY and the Treasury for the 10-year rate,
// runs the balance check and 'what the price implies' as the app does, counts the scores that really come out, and rewrites src/shared/analysis/reference.ts.
// --foreign (plan 2-2, task 2) reads sec-bench-foreign.json instead (the US symbols only) and prints concept coverage, taxonomy and currency only; it refuses --reference.
// --foreign --methods (plan 2-2, task 5) runs the HOME symbols (SAP.DE) as the app does: companyFor with the home ISINs, companyBlock
// (ADR rule, ECB rate, rate by currency), the balance check and 'what the price implies'; it counts per firm what came out and why
// not. --only SAP.DE,SHEL.L limits the firms. It never writes reference.ts.
// --tags lists, per firm that misses a core concept, the raw us-gaap tags whose name matches the regex (to find new tag names).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CONCEPTS } from '../src/shared/sec/concepts.ts'
import { atYear, isFinance, normalize } from '../src/shared/sec/normalize.ts'
import { asOfDay, finishedDaily, isGap } from '../src/shared/analysis/asof.ts'
import { fillBalance } from '../src/shared/analysis/balance.ts'
import { newSheet } from '../src/shared/analysis/facts.ts'
import { fillValuation, weeklyBeta } from '../src/shared/analysis/implied.ts'
import { isAdr, marketCap, shareAnchor } from '../src/shared/analysis/marketCap.ts'
import { benchmarkFor } from '../src/shared/analysis/coverage.ts'
import { setLang } from '../src/shared/i18n.ts'
import { ecbFx } from '../src/data/ecb.ts'
import { tenYearFor } from '../src/data/rates.ts'
import { homeIsins } from '../src/data/isin.ts'
import { companyFor } from '../src/data/sec/company.ts'
import { companyBlock } from '../src/main/analysisRun.ts'
import { fileCache } from '../src/main/secCache.ts'

const foreign = process.argv.includes('--foreign')
if (foreign && process.argv.includes('--reference')) { console.error('--reference cannot be combined with --foreign'); process.exit(1) }
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined }
const cache = arg('--cache')
if (!cache) throw new Error('--cache <dir> is required')
mkdirSync(cache, { recursive: true })
const UA = 'KandleOS/dev (contact@example.com)'
const CORE = ['revenue', 'cfo', 'capex', 'netIncome', 'shares', 'assets']
const firms = JSON.parse(readFileSync(new URL(foreign ? './sec-bench-foreign.json' : './sec-bench-firms.json', import.meta.url), 'utf8'))

let last = 0 // at most 10 requests per second: one every 120 ms
async function get(name, url, ua = UA) {
  const file = join(cache, name)
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
  const wait = last + 120 - Date.now()
  last = Date.now() + Math.max(0, wait)
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  const res = await fetch(url, { headers: { 'User-Agent': ua, Accept: 'application/json' } })
  if (!res.ok) throw new Error(`${res.status} ${url}`)
  const text = await res.text()
  writeFileSync(file, text)
  return JSON.parse(text)
}

const UA_YAHOO = 'KandleOS/dev (contact@example.com)'
const dailyOf = (j, symbol) => {
  const r = j?.chart?.result?.[0]
  const q = r?.indicators?.quote?.[0]
  if (!r?.timestamp || !q) return null
  const candles = []
  r.timestamp.forEach((time, i) => {
    if (q.close[i] == null || (candles.length && time <= candles.at(-1).time)) return
    candles.push({ time, open: q.open[i] ?? q.close[i], high: q.high[i] ?? q.close[i], low: q.low[i] ?? q.close[i], close: q.close[i], volume: q.volume[i] ?? 0 })
  })
  return { symbol, candles, currency: r.meta?.currency ?? '', timeZone: r.meta?.exchangeTimezoneName, source: 'Yahoo', splits: Object.values(r.events?.splits ?? {}) }
}
const yahoo = async (sym) => dailyOf(await get(`yahoo5-${sym}.json`, `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=5y&events=split`, UA_YAHOO), sym)
/** The splits after the day the share count is stated, as the app counts them (Yahoo split events). */
const splitsAfter = (d, anchor) => Math.round(d.splits.reduce((p, x) => (x?.numerator > 0 && x?.denominator > 0 && typeof x.date === 'number' && asOfDay(x.date, 'America/New_York') > anchor ? p * x.numerator / x.denominator : p), 1) * 1e4) / 1e4

if (foreign && process.argv.includes('--methods')) {
  setLang('de')
  const only = arg('--only')?.split(',')
  const list = Object.values(firms).flat().filter((e) => !only || only.includes(e.home))
  const nowS = Math.floor(Date.now() / 1000)
  const o = { cache: fileCache(join(cache, 'sec')), now: () => Date.now(), version: 'dev' }
  const deps = {
    company: (symbol) => companyFor(symbol, o, homeIsins),
    tenYear: (asOf, currency) => tenYearFor(asOf, currency, o),
    fx: (from, to, day) => ecbFx(from, to, day, 'dev')
  }
  const IMPLIED = 'Vom Kurs unterstelltes Wachstum'
  const lines = ['## Methoden je Firma (Heimat-Symbol, wie die App; Stand ' + asOfDay(nowS, 'America/New_York') + ')', '',
    '| Symbol | Daten | Kurs | Börsenwert | Z-Score | Bilanz-Check | Was der Kurs unterstellt | Grund |', '|---|---|---|---|---|---|---|---|']
  let nBal = 0
  let nVal = 0
  for (const e of list) {
    const sym = e.home
    let d = null
    try { d = await yahoo(sym) } catch { d = null }
    if (!d?.candles.length) { lines.push(`| ${sym} | - | - | - | - | nein | nein | Keine Kurse |`); continue }
    d.candles = finishedDaily(d.candles, sym, d.timeZone, nowS)
    const bench = benchmarkFor(sym)
    const b = bench ? await yahoo(bench).catch(() => null) : null
    const index = b ?? { what: 'Vergleichsindex', reason: 'Kein Vergleichsindex für diesen Markt' }
    const run = async (method) => {
      const s = newSheet(method, [sym], nowS, 'de')
      const c = await companyBlock(s, { method, symbols: [sym], provider: 'lmstudio', model: 'bench' }, d, index, nowS, { ...deps, splitFactor: async (_, anchor) => splitsAfter(d, anchor) })
      const capFacts = s.facts.length
      if (!isGap(c.f)) method === 'balance' ? fillBalance(s, c.f, c.cap, false, c.adr) : fillValuation(s, c.f, c.cap, c.beta, c.rate, false)
      return { s, c, ok: s.facts.length > capFacts }
    }
    const bal = await run('balance')
    const val = await run('valuation')
    const f = bal.c.f
    const cap = bal.c.cap
    const capText = isGap(cap) ? 'Lücke: ' + cap.reason : `${(cap.value / 1e9).toFixed(1)} Mrd. ${cap.currency}${cap.fx ? ` (EZB ${cap.fx.from}→${cap.currency} ${cap.fx.rate.toFixed(4)} vom ${cap.fx.date})` : ''}`
    const z = bal.s.facts.find((x) => x.label.startsWith('Altman Z-Score'))?.label ?? bal.s.gaps.find((g) => g.what.startsWith('Altman Z-Score'))?.what ?? '-'
    const implied = val.s.facts.some((x) => x.label.startsWith(IMPLIED))
    const reason = [!bal.ok && (bal.s.gaps.find((g) => g.what === 'Firmendaten' || g.what === 'Bilanz-Check')?.reason ?? 'keine Kennzahl'),
      !implied && (val.s.gaps.find((g) => g.what === 'Was der Kurs unterstellt' || g.what === 'Firmendaten')?.reason ?? 'keine Angabe')].filter(Boolean).join('; ')
    if (bal.ok) nBal++
    if (implied) nVal++
    lines.push(`| ${sym} | ${isGap(f) ? '-' : `${f.name}, ${f.taxonomy}, ${f.currency}, ${f.lastAnnual?.form ?? '-'}`} | ${d.currency} | ${capText} | ${z} | ${bal.ok ? 'ja' : 'nein'} | ${implied ? 'ja' : 'nein'} | ${reason || '-'} |`)
  }
  lines.push('', `Bilanz-Check: ${nBal} von ${list.length}; Was der Kurs unterstellt: ${nVal} von ${list.length}.`)
  const text = lines.join('\n')
  if (arg('--out')) writeFileSync(arg('--out'), text + '\n', 'utf8')
  else console.log(text)
  process.exit(0)
}

const tickers = Object.values(await get('tickers.json', 'https://www.sec.gov/files/company_tickers.json'))
const now = Date.now() / 1000
const rows = [] // { group, ticker, fin, f | gap, raw }
for (const [group, list] of Object.entries(firms)) {
  for (const entry of list) {
    const ticker = foreign ? entry.us : entry
    try {
      const row = tickers.find((r) => r.ticker === ticker)
      if (!row) throw new Error('ticker unknown')
      const cik = String(row.cik_str).padStart(10, '0')
      const sub = await get(`sub-${cik}.json`, `https://data.sec.gov/submissions/CIK${cik}.json`)
      const raw = await get(`facts-${cik}.json`, `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`)
      const sic = Number.parseInt(String(sub.sic), 10)
      const c = { cik, name: String(sub.name ?? ticker), sic: Number.isFinite(sic) ? sic : null, facts: raw.facts ?? {} }
      const f = normalize(c, now)
      rows.push({ group, ticker, fin: (!foreign && group === 'Finanz') || isFinance(c.sic), f, c })
    } catch (e) {
      rows.push({ group, ticker, fin: !foreign && group === 'Finanz', f: { what: 'fetch', reason: String(e) }, c: null })
    }
  }
}

// How one concept stands at the newest year end of one firm.
const STOCK = new Set(['receivables', 'currentAssets', 'currentLiabilities', 'assets', 'liabilities', 'longTermDebt', 'shortTermDebt', 'equity', 'retainedEarnings', 'cash', 'securities', 'ppe', 'shares'])
function state(f, concept) {
  if (isGap(f)) return 'missing'
  const end = f.yearEnds.at(-1)
  const v = concept === 'shares' ? f.latest.shares : STOCK.has(concept) ? f.latest[concept] : atYear(f, concept, end)
  if (v) return v.mark
  const any = (f.annual[concept]?.length ?? 0) + (f.balances[concept]?.length ?? 0)
  return any || (concept === 'shares' && f.notReported.shares) ? 'notReported' : 'missing'
}
const label = { exact: 'gefunden', substitute: 'ersatzweise', composed: 'zusammengesetzt', notReported: 'nicht ausgewiesen', missing: 'fehlt' }
const pct = (n, d) => (d ? `${Math.round((100 * n) / d)} %` : '-')

const out = []
const concepts = Object.keys(CONCEPTS)
for (const [title, sel] of [['Nicht-Finanzfirmen', (r) => !r.fin], ['Finanzfirmen', (r) => r.fin]]) {
  const set = rows.filter(sel)
  out.push(`## ${title} (${set.length})`, '', '| Begriff | gefunden | ersatzweise | zusammengesetzt | nicht ausgewiesen | fehlt | alle drei Funde |', '|---|---|---|---|---|---|---|')
  for (const k of concepts) {
    const cnt = Object.fromEntries(Object.keys(label).map((s) => [s, 0]))
    for (const r of set) cnt[state(r.f, k)]++
    out.push(`| ${CORE.includes(k) ? '**' + k + '**' : k} | ${Object.keys(label).map((s) => pct(cnt[s], set.length)).join(' | ')} | ${pct(cnt.exact + cnt.substitute + cnt.composed, set.length)} |`)
  }
  out.push('')
}

out.push('## Firma -> fehlende Kernbegriffe (am neuesten Jahresende, ohne Funde)', '')
for (const r of rows) {
  if (isGap(r.f)) { out.push(`- ${r.ticker}${r.fin ? ' (Finanz)' : ''}: ganze Firma ohne Daten: ${r.f.reason}`); continue }
  const miss = CORE.filter((k) => !['exact', 'substitute', 'composed'].includes(state(r.f, k)))
  if (miss.length) out.push(`- ${r.ticker}${r.fin ? ' (Finanz)' : ''}: ${miss.map((k) => `${k} (${label[state(r.f, k)]})`).join(', ')}`)
}

out.push('', '## Nicht ausgewiesen am neuesten Jahresende, Bestandsgrößen (Anzahl Nicht-Finanzfirmen)', '')
const nf = rows.filter((r) => !r.fin && !isGap(r.f))
for (const k of concepts.filter((c) => STOCK.has(c))) {
  const n = nf.filter((r) => state(r.f, k) === 'notReported' || state(r.f, k) === 'missing').length
  out.push(`- ${k}: ${n} von ${nf.length}`)
}

if (foreign) {
  out.push('', '## Taxonomie und Währung je Firma', '')
  for (const r of rows) out.push(`- ${r.ticker}${r.fin ? ' (Finanz)' : ''}: ${isGap(r.f) ? 'Lücke: ' + r.f.reason : `${r.f.taxonomy}, ${r.f.currency}, letzter Jahresabschluss ${r.f.yearEnds.at(-1)}`}`)
}
const kt = foreign ? [] : rows.filter((r) => !isGap(r.f) && r.c && Object.values(r.c.facts['us-gaap']?.Assets?.units ?? {}).flat().some((x) => x.form === '10-KT' && r.f.yearEnds.some((e) => Math.abs(Date.parse(e) - Date.parse(x.end)) <= 3 * 86400000)))
// A 10-KT is a US form: foreign mode has no such section.
if (!foreign) out.push('', '## Firmen mit 10-KT als Jahresende', '', kt.map((r) => r.ticker).join(', ') || '(keine)')
const old = rows.filter((r) => !isGap(r.f) && now - Date.parse(r.f.lastReport.end) / 1000 > 400 * 86400)
out.push('', `## Neuester ${foreign ? 'Bericht' : 'us-gaap-Bericht'} älter als 400 Tage oder ohne Daten`, '', ...rows.filter((r) => isGap(r.f) || old.includes(r)).map((r) => `- ${r.ticker}: ${isGap(r.f) ? r.f.reason : `letzter Bericht ${r.f.lastReport.end}`}`))

if (arg('--tags')) {
  const re = new RegExp(arg('--tags'), 'i')
  out.push('', `## Rohe Tags /${arg('--tags')}/ bei Firmen mit fehlenden Kernbegriffen`, '')
  for (const r of rows) {
    if (!r.c || isGap(r.f)) continue
    const miss = CORE.filter((k) => !['exact', 'substitute', 'composed'].includes(state(r.f, k)))
    if (!miss.length) continue
    const tags = Object.entries(r.c.facts[r.f.taxonomy] ?? {}).filter(([n]) => re.test(n)).map(([n, v]) => `${n}@${Object.values(v.units).flat().map((x) => x.end).sort().at(-1)}`)
    out.push(`- ${r.ticker} [${miss.join(',')}]: ${tags.join(', ')}`)
  }
}
if (process.argv.includes('--reference')) {
  setLang('de')
  const nowS = Math.floor(Date.now() / 1000)
  const day = asOfDay(nowS, 'America/New_York')
  const rate = await tenYearFor(nowS, 'USD', { cache: fileCache(join(cache, 'sec')), now: () => Date.now(), version: 'dev' })
  const spy = await yahoo('SPY')
  const L = { F: 'Piotroski F-Score', Z: 'Altman Z-Score', M: 'Beneish M-Score', I: 'Vom Kurs unterstelltes Wachstum des freien Cashflows im ersten Jahr, danach über zehn Jahre auslaufend', D: 'Abstand des unterstellten Wachstums zur Mitte (Prozentpunkte)' }
  const count = { F: 0, Z: 0, M: 0, I: 0 }
  const why = { F: new Map(), Z: new Map(), M: new Map(), I: new Map() }
  const lines = []
  const distances = []
  let bounded = 0
  const set = rows.filter((r) => !r.fin)
  for (const r of set) {
    const reasonOf = (s, key, labels) => (s.gaps.find((g) => labels.some((l) => g.what.startsWith(l)))?.reason ?? 'keine Angabe')
    const note = (k, reason) => { why[k].set(reason, (why[k].get(reason) ?? 0) + 1); lines.push(`- ${r.ticker} ${k}: ${reason}`) }
    if (isGap(r.f)) { for (const k of Object.keys(count)) note(k, `Firmendaten: ${r.f.reason}`); continue }
    let d = null
    try { d = await yahoo(r.ticker) } catch (e) { d = null }
    const factor = d ? splitsAfter(d, shareAnchor(r.f) ?? '0000') : { what: 'Splits', reason: 'Splits nicht bekannt' }
    // A 20-F filer among the US firms gets the ADR rule, as in the app: never a cap the app refuses. US prices, so no rate.
    const adr = isAdr(r.ticker, r.f)
    const cap = adr ? { what: 'Börsenwert', reason: 'Börsenwert nicht sicher: Verhältnis von gehandeltem Papier zu Aktie unbekannt' } : d ? marketCap(d, r.f, factor, null) : { what: 'Börsenwert', reason: 'Keine Kurse' }
    const beta = d && spy ? weeklyBeta(d, spy, nowS) : { what: 'Beta', reason: 'Keine Kurse' }
    const bal = newSheet('fundamentals', [r.ticker], nowS, 'de')
    fillBalance(bal, r.f, cap, false, adr)
    const val = newSheet('fundamentals', [r.ticker], nowS, 'de')
    fillValuation(val, r.f, cap, beta, rate, false)
    const has = (s, l) => s.facts.some((x) => x.label === l || x.label.startsWith(l + ': '))
    if (has(bal, L.F)) count.F++; else note('F', reasonOf(bal, 'F', [L.F]))
    if (bal.facts.some((x) => x.label.startsWith(L.Z))) count.Z++; else note('Z', reasonOf(bal, 'Z', [L.Z]))
    if (has(bal, L.M)) count.M++; else note('M', reasonOf(bal, 'M', [L.M]))
    if (has(val, L.I)) { count.I++; if (!val.facts.some((x) => x.label === L.I)) bounded++ } else note('I', val.gaps[0]?.reason ?? 'keine Angabe')
    const dist = val.facts.find((x) => x.label === L.D)
    if (dist) distances.push(dist.value)
    if (isGap(beta)) lines.push(`- ${r.ticker} Beta: ${beta.reason}`)
  }
  const sorted = [...distances].sort((a, b) => a - b)
  const q = (p) => { const i = (sorted.length - 1) * p; const lo = Math.floor(i); return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo) }
  const r2 = (x) => Math.round(x * 100) / 100
  const ref = { date: day, firms: sorted.length, median: r2(q(0.5)), q1: r2(q(0.25)), q3: r2(q(0.75)) }
  const n = set.length
  out.push('', `## Task 6: Referenz und Was beim Nutzer ankommt (Stand ${day}, Zins 10 Jahre: ${isGap(rate) ? 'Lücke ' + rate.reason : rate.pct + ' % vom ' + rate.date + ' (Treasury)'})`, '')
  out.push(`Referenz (unterstelltes Wachstum − Mitte, Prozentpunkte): ${ref.firms} Firmen, Median ${ref.median}, q1 ${ref.q1}, q3 ${ref.q3}.`, '')
  out.push('| Kennzahl | herausgekommen | Untergrenze |', '|---|---|---|')
  for (const [k, name, floor] of [['F', 'F-Score', 80], ['Z', 'Z-Score', 80], ['M', 'M-Score', null], ['I', 'unterstelltes Wachstum', 70]])
    out.push(`| ${name} | ${count[k]} von ${n} (${Math.round((100 * count[k]) / n)} %) | ${floor === null ? 'keine Untergrenze (nur Information)' : `${floor} % ${Math.round((100 * count[k]) / n) >= floor ? 'erreicht' : 'VERFEHLT'}`} |`)
  out.push('', `Davon unterstelltes Wachstum nur als „mehr/weniger als“ (Suchgrenze): ${bounded}.`, '', '### Hauptgründe je Kennzahl (Anzahl Firmen)', '')
  for (const k of Object.keys(why)) out.push(`- ${k}: ${[...why[k]].sort((a, b) => b[1] - a[1]).map(([w, c]) => `${w} (${c})`).join('; ') || '-'}`)
  out.push('', '### Je Firma', '', ...lines)
  if (!isGap(rate) && ref.firms >= 10)
    writeFileSync(new URL('../src/shared/analysis/reference.ts', import.meta.url), `// Generated by \`node --experimental-strip-types scripts/sec-bench.mjs --cache <dir> --reference\`; do not edit by hand.\n// The market's spread of (implied growth - the firm's own median 3-year revenue growth), in percentage points.\nexport const IMPLIED_REFERENCE = { date: '${ref.date}', firms: ${ref.firms}, median: ${ref.median}, q1: ${ref.q1}, q3: ${ref.q3} }\n`, 'utf8')
}
const text = out.join('\n')
if (arg('--out')) writeFileSync(arg('--out'), text + '\n', 'utf8')
else console.log(text)
