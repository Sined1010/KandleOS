// Dev-only check (plan 2-4a, task 4): runs secInsider over a list of firms and prints one line per firm.
// Usage: node --experimental-strip-types scripts/sec-insider.mjs --cache <dir> --as-of 2026-12-15T21:00:00Z [--only AAPL,PLTR]
// Without --only it runs the 45 firms of the earlier measurement, one after the other. Requests are counted at the http layer.
import { mkdirSync } from 'node:fs'
import { fetchHttp, setHttp } from '../src/data/http.ts'
import { homeIsins } from '../src/data/isin.ts'
import { secInsider } from '../src/data/sec/insider.ts'
import { isGap } from '../src/shared/analysis/asof.ts'
import { setLang } from '../src/shared/i18n.ts'
import { fileCache } from '../src/main/secCache.ts'

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined }
const cache = arg('--cache')
const asOf = Date.parse(arg('--as-of') ?? '') / 1000
if (!cache || !Number.isFinite(asOf)) throw new Error('--cache <dir> and --as-of <ISO time> are required')
mkdirSync(cache, { recursive: true })
setLang('de')
const FIRMS = 'AAPL MSFT NVDA AMD ORCL CRM INTC PLTR JNJ LLY UNH MRK ISRG CAT GE BA HON KO PEP NKE TSLA WMT AMZN COST HD TGT CVX COP OXY NEE DUK JPM BAC GS BRK-B META GOOGL NFLX DIS T TSM TM SHEL AZN KHC'.split(' ')
const list = arg('--only')?.split(',') ?? FIRMS

let requests = 0
setHttp((url, init) => { requests++; return fetchHttp(url, init) })
const o = { cache: fileCache(cache), now: () => Date.now(), version: 'dev' }
const mio = (v) => (v === null ? 'keine Summe' : (v / 1e6).toFixed(1) + ' Mio')
for (const symbol of list) {
  const t0 = Date.now()
  requests = 0
  const r = await secInsider(symbol, asOf, o, homeIsins)
  const rest = `${((Date.now() - t0) / 1000).toFixed(1)}s ${requests} Abrufe`
  console.log(isGap(r)
    ? `${symbol.padEnd(7)} Lücke: ${r.reason} | ${rest}`
    : `${symbol.padEnd(7)} Käufer ${r.buyers} Verkäufer ${r.sellers} nurPlan ${r.planOnly} | Kauf ${mio(r.bought)} Verkauf ${mio(r.sold)} | Programm ${r.program} PlanKauf ${r.planBuys} Großaktionär ${r.holders} | ${rest}`)
}
