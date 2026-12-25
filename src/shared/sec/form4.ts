export interface Form4Row { side: 'buy' | 'sell'; /** day of the trade; null when unreadable or after the filing */ day: string | null; shares: number; price: number | null; /** employee plan or dividend reinvestment */ program: boolean }
/** One filing, reduced: no names. `owner`: CIK of the first reporting owner (joint filers count as one). */
export interface Form4 { filed: string; owner: string; /** a holder above 10 % who is neither director nor officer */ holder: boolean; /** null: the filing has no such field (older forms), or its text contradicts the field */ plan: boolean | null; /** 4/A only: filing day of the original */ amends?: string; rows: Form4Row[] }

interface Block { attrs: string; body: string; end: number }

// indexOf scan instead of one big regex: stays linear on broken or huge text
function block(s: string, name: string, from = 0): Block | null {
  let i = s.indexOf(`<${name}`, from)
  while (i >= 0 && !/[>\s/]/.test(s[i + 1 + name.length] ?? '')) i = s.indexOf(`<${name}`, i + 1)
  if (i < 0) return null
  const gt = s.indexOf('>', i)
  if (gt < 0) return null
  const attrs = s.slice(i + 1 + name.length, gt)
  if (s[gt - 1] === '/') return { attrs, body: '', end: gt + 1 }
  const close = s.indexOf(`</${name}>`, gt)
  if (close < 0) return null
  return { attrs, body: s.slice(gt + 1, close), end: close + name.length + 3 }
}

function* blocks(s: string, name: string): Generator<Block> {
  for (let b = block(s, name); b; b = block(s, name, b.end)) yield b
}

/** The text without the first block of that name (an unclosed block cuts to the end). */
function cut(s: string, name: string): string {
  const i = s.indexOf(`<${name}`)
  if (i < 0) return s
  const b = block(s, name)
  return b ? s.slice(0, i) + s.slice(b.end) : s.slice(0, i)
}

/** `<tag><value>x</value></tag>` or `<tag>x</tag>`; null when absent or empty. */
function text(s: string, name: string): string | null {
  const b = block(s, name)
  if (!b) return null
  const v = (block(b.body, 'value') ?? b).body.trim()
  return v === '' ? null : v
}

const num = (s: string | null) => (s !== null && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(s) && Number.isFinite(Number(s)) ? Number(s) : null)
const flag = (s: string | null) => (s === null ? null : /^(?:1|true)$/i.test(s) ? true : /^(?:0|false)$/i.test(s) ? false : null)
const cikOf = (s: string | null) => (s !== null && /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : null)
const idOf = (attrs: string) => /\bid\s*=\s*["']([^"']*)["']/.exec(attrs)?.[1]

export function isDay(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const t = Date.parse(`${s}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s
}

// a bare "purchase plan" may be a personal trading plan, so only the employee and reinvestment wordings count
const PROGRAM = /employee\s+(?:stock|share)\s+purchase|ESPP|dividend\s+reinvest/i
// "10b5-1" as filers write it: "10b-5-1", "10b5 1", a typographic hyphen (as a character or an XML reference)
const HYPHEN = String.raw`(?:[-\s\u2010-\u2013]|&#(?:82(?:0[89]|1[01])|x201[0-3]);)`
const PLAN = new RegExp(`10b${HYPHEN}?5${HYPHEN}1(?!\\d)`, 'i')

/** 'other': the firm is not the issuer. null: no readable filing. */
export function parseForm4(xml: string, cik: string, filed: string): Form4 | 'other' | null {
  // a cut-off filing must never be counted as a complete one
  if (typeof xml !== 'string' || !isDay(filed) || !xml.includes('</ownershipDocument>')) return null
  const type = text(xml, 'documentType')
  if (type !== '4' && type !== '4/A') return null
  const issuer = cikOf(text(block(xml, 'issuer')?.body ?? '', 'issuerCik'))
  const owner = block(xml, 'reportingOwner')
  const ownerCik = owner && cikOf(text(owner.body, 'rptOwnerCik'))
  if (issuer === null || !ownerCik || !owner) return null
  if (issuer !== cikOf(cik)) return 'other'
  let amends: string | undefined
  if (type === '4/A') {
    const orig = text(xml, 'dateOfOriginalSubmission')
    if (!isDay(orig)) return null
    amends = orig
  }

  const rel = block(owner.body, 'reportingOwnerRelationship')?.body ?? ''
  const holder = flag(text(rel, 'isTenPercentOwner')) === true && flag(text(rel, 'isDirector')) !== true && flag(text(rel, 'isOfficer')) !== true

  const notes = new Map<string, { program: boolean; plan: boolean }>() // both verdicts once per footnote, not once per citing row
  for (const n of blocks(xml, 'footnote')) {
    const id = idOf(n.attrs)
    if (id !== undefined) notes.set(id, { program: PROGRAM.test(n.body), plan: PLAN.test(n.body) })
  }

  const rows: Form4Row[] = []
  let saleNamesPlan = false
  for (let from = 0; ;) {
    const t = block(xml, 'nonDerivativeTransaction', from)
    if (!t) {
      if (xml.indexOf('<nonDerivativeTransaction', from) >= 0) return null // an opening tag without its own closing tag
      break
    }
    if (t.body.includes('<nonDerivativeTransaction')) return null
    from = t.end
    const code = text(t.body, 'transactionCode')?.toUpperCase()
    if (code !== 'P' && code !== 'S') continue
    const shares = num(text(t.body, 'transactionShares'))
    if (shares === null || shares <= 0) return null
    const price = num(text(t.body, 'transactionPricePerShare'))
    // only a purchase can be a programme row, and there only a note on the trade itself counts, not one on the holdings after it
    const trade = code === 'P' ? cut(cut(t.body, 'postTransactionAmounts'), 'ownershipNature') : t.body
    const verdict = code === 'P' ? 'program' : 'plan'
    let cited = false
    for (let i = trade.indexOf('<footnoteId'); i >= 0 && !cited;) {
      const gt = trade.indexOf('>', i)
      if (gt < 0) break
      const id = idOf(trade.slice(i + 11, gt))
      cited = id !== undefined && notes.get(id)?.[verdict] === true
      i = trade.indexOf('<footnoteId', gt)
    }
    if (code === 'S' && cited) saleNamesPlan = true
    const day = text(t.body, 'transactionDate')
    rows.push({ side: code === 'P' ? 'buy' : 'sell', day: isDay(day) && day <= filed ? day : null, shares, price: price !== null && price > 0 ? price : null, program: code === 'P' && cited })
  }
  const box = flag(text(xml, 'aff10b5One'))
  // some filers leave the box at 0 although the filing's own text names the plan
  const contradicts = box === false && rows.some((r) => r.side === 'sell') && (saleNamesPlan || PLAN.test(block(xml, 'remarks')?.body ?? ''))
  return { filed, owner: ownerCik, holder, plan: contradicts ? null : box, ...(amends ? { amends } : {}), rows }
}

export interface SecInsider {
  buyers: number; sellers: number
  /** Sellers whose sales all ran under a fixed plan; null when a seller's filing does not say. */
  planOnly: number | null
  /** USD; null when it cannot be summed (no 10-K filer, a price is missing, a correction has rows of that side). */
  bought: number | null; sold: number | null
  /** Day of the latest trade; null without one or when a filing of that side leaves it open (no readable day, a correction). */
  lastBuy: string | null; lastSell: string | null
  /** Left-out programme purchases; purchases under a plan; large holders among the people. */
  program: boolean; planBuys: boolean; holders: boolean
  /** The newest annual report known at the cut-off is not a 10-K. */
  foreign: boolean
  /** The SEC's name of the firm when an ISIN led to it. */
  firm?: string
}

export function sumForm4(list: Form4[], usd: boolean): Omit<SecInsider, 'foreign'> {
  const people = { buy: new Set<string>(), sell: new Set<string>() }
  const sums = { buy: 0, sell: 0 }
  const blocked = { buy: !usd, sell: !usd }
  const days: Record<Form4Row['side'], (string | null)[]> = { buy: [], sell: [] }
  let program = false, planBuys = false, holders = false
  const plans = new Map<string, Set<boolean | null>>()
  for (const f of list) {
    const kept = f.rows.filter((r) => !r.program)
    if (f.rows.some((r) => r.program && r.side === 'buy')) program = true
    for (const r of kept) {
      people[r.side].add(f.owner)
      days[r.side].push(f.amends ? null : r.day)
      if (f.amends || r.price === null) blocked[r.side] = true
      else sums[r.side] += r.shares * r.price
    }
    if (kept.length && f.holder) holders = true
    if (kept.some((r) => r.side === 'buy') && f.plan === true) planBuys = true
    if (kept.some((r) => r.side === 'sell')) plans.set(f.owner, (plans.get(f.owner) ?? new Set()).add(f.plan))
  }
  let planOnly: number | null = 0
  for (const p of plans.values()) {
    if (p.has(false)) continue
    if (p.has(null)) { planOnly = null; break }
    planOnly++
  }
  const last = (l: (string | null)[]): string | null => (l.includes(null) ? null : (l.sort().at(-1) ?? null))
  return {
    buyers: people.buy.size, sellers: people.sell.size, planOnly,
    bought: blocked.buy ? null : sums.buy, sold: blocked.sell ? null : sums.sell,
    lastBuy: last(days.buy), lastSell: last(days.sell),
    program, planBuys, holders,
  }
}
