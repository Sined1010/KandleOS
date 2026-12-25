// Text from SEC report HTML: paragraph blocks, the risk-factor section and MD&A reason sentences. Pure, no network.
// Rules come from the 2-4c probe (42 firms); see the plan before changing a threshold.

/** strong: more than 90 % of the characters are bold, italic or underlined; lead: the styled start of the block; table: inside a table */
export type Block = { text: string; strong: boolean; lead: string; table: boolean }
export type Risk = { head: string; body: string }
/** chars: length of the whole section, for the plausibility check */
export type RiskList = { items: Risk[]; chars: number; how: 'item' | 'name' }
export type RiskDiff = { same: number; reworded: [old: string, now: string][]; added: Risk[]; dropped: string[] }

const ENT: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', bull: '•', reg: '®', trade: '™' }
// Old reports write &#146; for ’: 128–159 mean Windows' characters, as in every browser (a space where it has none).
const WINDOWS = '€ ‚ƒ„…†‡ˆ‰Š‹Œ Ž  ‘’“”•–—˜™š›œ žŸ'
const code = (n: number) => (n >= 128 && n < 160 ? WINDOWS[n - 128] : Number.isInteger(n) && n <= 0x10ffff ? String.fromCodePoint(n) : ' ')
const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (_, e: string) =>
  e[0] === '#' ? code(/x/i.test(e[1]) ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e] ?? ' '))
const BLOCK = new Set(['div', 'p', 'td', 'tr', 'li', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br', 'hr', 'ul', 'ol'])
const VOID = new Set(['br', 'hr', 'img', 'meta', 'link', 'input', 'col'])
const space = (s: string) => s.replace(/\s+/g, ' ').trim()

type Style = { tag: string; h: boolean; b: boolean; i: boolean; u: boolean }

export function htmlBlocks(html: string): Block[] {
  const out: Block[] = [], stack: Style[] = []
  let table = 0, hidden = 0
  const fresh = () => ({ t: '', b: 0, i: 0, u: 0, n: 0, table, lead: '', open: true })
  let cur = fresh()
  const flush = () => {
    const text = space(cur.t)
    if (text) out.push({ text, strong: Math.max(cur.b, cur.i, cur.u) / cur.n > 0.9, lead: space(cur.lead), table: cur.table > 0 })
    cur = fresh()
  }
  // Walked with indexOf: a pattern searches to the end again for each comment or tag that never closes.
  const find = (what: string) => {
    let last = 0
    return (from: number) => (last < 0 || last > from ? last : (last = html.indexOf(what, from)))
  }
  const commentEnd = find('-->'), tagEnd = find('>')
  const open = new Map<string, number>()
  for (let at = 0; at < html.length; ) {
    if (html[at] !== '<') {
      const lt = html.indexOf('<', at), end = lt < 0 ? html.length : lt
      const raw = html.slice(at, end)
      at = end
      if (hidden) continue
      const t = decode(raw), n = t.replace(/\s/g, '').length, s = stack.at(-1)
      cur.t += t; cur.n += n
      if (cur.open) { if (s?.b || s?.i || s?.u || !n) cur.lead += t; else cur.open = false }
      if (s?.b) cur.b += n
      if (s?.i) cur.i += n
      if (s?.u) cur.u += n
      continue
    }
    if (html.startsWith('<!--', at)) {
      const end = commentEnd(at + 4)
      at = end < 0 ? at + 1 : end + 3
      continue
    }
    const gt = tagEnd(at), m = gt < 0 ? null : /^<(\/?)([a-zA-Z][\w:-]*)/.exec(html.slice(at, gt))
    // A "<" that opens nothing drops out; what follows is text.
    if (!m) { at++; continue }
    const tag = m[2].toLowerCase(), close = !!m[1], attrs = html.slice(at + m[0].length, gt)
    at = gt + 1
    if (BLOCK.has(tag)) flush()
    if (tag === 'table') { table += close ? -1 : 1; cur.table = table }
    if (VOID.has(tag) || attrs.endsWith('/')) continue
    if (close) {
      if (!open.get(tag)) continue
      const k = stack.findLastIndex((x) => x.tag === tag)
      for (const x of stack.splice(k)) { if (x.h) hidden--; open.set(x.tag, open.get(x.tag)! - 1) }
      continue
    }
    const p = stack.at(-1), st = /style\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs)?.[2] ?? ''
    const w = /font-weight\s*:\s*(\w+)/i.exec(st)?.[1]
    const h = /display\s*:\s*none/i.test(st) || tag === 'ix:header' || tag === 'script' || tag === 'style'
    if (h) hidden++
    open.set(tag, (open.get(tag) ?? 0) + 1)
    stack.push({
      tag, h,
      b: tag === 'b' || tag === 'strong' || /^h\d$/.test(tag) || (w ? /bold|[6-9]00/i.test(w) : !!p?.b),
      i: tag === 'i' || tag === 'em' || (/font-style/i.test(st) ? /italic/i.test(st) : !!p?.i),
      u: tag === 'u' || (/text-decoration/i.test(st) ? /underline/i.test(st) : !!p?.u)
    })
  }
  flush()
  return out
}

type Section = { i: number; j: number; n: number }

// longest stretch between a start and an end heading (headings are short blocks)
function section(bl: Block[], start: RegExp, end: RegExp): Section | null {
  let best: Section | null = null
  // From the back: the next end heading and the text up to it stand ready for each start. The longest wins, the first of equals.
  let j = -1, n = 0
  for (let i = bl.length - 1; i >= 0; i--) {
    const x = bl[i].text
    if (j >= 0 && x.length <= 200 && start.test(x) && (!best || n >= best.n)) best = { i, j, n }
    if (x.length < 200 && end.test(x)) { j = i; n = 0 } else n += x.length
  }
  return best
}

// fallback when "Item 1A" is only a reference (Intel, McDonald's) or a 20-F is laid out like an annual report
const START2 = /^(risk factors|principal risks( and uncertainties)?( \(risk factors\))?)\.?$/i
const END2 = /^(item\s*\d|cybersecurity|unresolved staff comments|properties|legal proceedings|other key information|information about our executive officers|management.s discussion|quantitative and qualitative|our people|corporate governance|directors.? report|financial statements|viability statement|shareholder information|additional information)\b/i
const words = (s: string) => s.split(/\s+/).length

function riskSection(bl: Block[], form: string): (Section & { how: 'item' | 'name' }) | null {
  const a = form === '10-K'
    ? section(bl, /^(part i,? )?item\s*1a\b/i, /^item\s*1b\b|^item\s*1c\b|^item\s*2\b/i)
    : section(bl, /^(item\s*)?3\.?\s*d\b|^(d\.\s*)?risk factors\.?$/i, /^item\s*4\b|^information on the company\.?$/i)
  if (a && a.n >= 5000) return { ...a, how: 'item' }
  const b = section(bl, START2, END2)
  return b ? { ...b, how: 'name' } : a && { ...a, how: 'item' }
}

/** form: '10-K', anything else is read as a 20-F. null: no risk section. */
export function riskList(html: string, form: string): RiskList | null {
  const bl = htmlBlocks(html), sec = riskSection(bl, form)
  if (!sec) return null
  const out: Risk[] = []
  for (const b of bl.slice(sec.i + 1, sec.j)) {
    if (/^(table of contents|\d{1,3}|part i+)$/i.test(b.text) || START2.test(b.text) || /^principal risks and uncertainties.*continued$/i.test(b.text) || /^the (above|foregoing|preceding) summary\b/i.test(b.text)) continue
    const head = b.strong && b.text.length >= 15 && b.text.length <= 700 && !b.text.startsWith('•') ? b.text
      : !b.strong && b.lead.length >= 15 && words(b.lead) >= 3 && b.text.length > b.lead.length + 40 ? b.lead : null
    if (head) out.push({ head, body: head === b.text ? '' : b.text.slice(head.length) })
    else if (out.length) out[out.length - 1].body += '\n' + b.text
  }
  // shorter entries are group titles without text of their own
  return { items: out.filter((r) => r.body.replace(/\s/g, '').length > 80), chars: sec.n, how: sec.how }
}

/** false means the headings cannot be read safely: a gap, never "nothing new" */
export function plausibleRisks(r: RiskList | null): boolean {
  if (!r) return false
  const n = r.items.length, lens = r.items.map((x) => x.body.length)
  // Real reports list up to about 120; the comparison takes each with each.
  if (n < 8 || n > 300) return false
  const sentence = r.items.filter((x) => /[a-z]/.test(x.head) && words(x.head) >= 6).length
  const lower = r.items.filter((x) => /^[a-z]/.test(x.head)).length
  return lens.reduce((a, b) => a + b, 0) / r.chars >= 0.8 && Math.max(...lens) <= 30000 && r.chars / n <= 8000 &&
    sentence / n >= 0.6 && lower / n <= 0.1 && r.chars >= 15000 && r.chars <= 400000
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
const grams = (s: string) => { const w = plain(s).split(' '); return new Set(w.map((x, i) => x + ' ' + (w[i + 1] ?? ''))) }
const dice = (A: Set<string>, B: Set<string>) => { let n = 0; for (const x of A) if (B.has(x)) n++; return (2 * n) / (A.size + B.size) }
// A "...risks" ending is a group title only as a short noun phrase; sentences ending so are real risks.
// A heading that names the section itself ("ITEM 1A. RISK FACTORS", "Risk Factor Summary", an intro) is no risk either.
const SENTENCE_WORD = /\b(we|our|may|could|can|exposes?|subjects?|presents?|is|are)\b/i
export const groupTitle = (head: string): boolean => {
  const h = head.trim()
  const short = (n: number) => h.split(/\s+/).length <= n && !SENTENCE_WORD.test(h)
  return /^risks? (related|relating) to\b/i.test(h) || (/\brisk factors?\b/i.test(h) && (short(6) || /^the following\b/i.test(h))) || (/\brisks\.?$/i.test(h) && short(8) && !/\b(us|Us)\b/.test(h))
}

export function compareRisks(now: Risk[], old: Risk[]): RiskDiff {
  now = now.filter((r) => !groupTitle(r.head)); old = old.filter((r) => !groupTitle(r.head))
  const seen = (r: Risk) => ({ head: plain(r.head), h: grams(r.head), b: grams(r.body.slice(0, 1500)) })
  const before = old.map(seen)
  const used = new Set<number>(), rest: Risk[] = [], diff: RiskDiff = { same: 0, reworded: [], added: [], dropped: [] }
  for (const r of now) {
    const head = plain(r.head)
    const k = before.findIndex((o, i) => !used.has(i) && o.head === head)
    if (k >= 0) { used.add(k); diff.same++ } else rest.push(r)
  }
  for (const r of rest) {
    let best = -1, v = 0
    const it = seen(r)
    before.forEach((o, i) => {
      if (used.has(i)) return
      const q = Math.max(dice(o.h, it.h), 0.95 * dice(o.b, it.b))
      if (q > v) { v = q; best = i }
    })
    if (v >= 0.4) { used.add(best); diff.reworded.push([old[best].head, r.head]) } else diff.added.push(r)
  }
  diff.dropped = old.filter((_, i) => !used.has(i)).map((o) => o.head)
  return diff
}

const CAUSE = /\b(due to|driven by|primarily|reflect(?:s|ed|ing)|as a result of|attributable to|offset by|resulting from|because of)\b/i
const MOVE = /\b(increas|decreas|higher|lower|grew|growth|declin|improv|compared)/i
// only figures the quarter review shows
const METRIC = /\b(revenue|net sales|sales|gross margin|gross profit|operating (income|margin|expenses)|net income|earnings per share|diluted|cash (provided|flow)|free cash flow|capital expenditures|net interest income|noninterest revenue)\b/i
const NOISE = /\b(effective tax rate|income tax|forward-looking|foreign currenc(y|ies) (derivative|hedg)|fair value of (the )?derivative|lawsuits?|litigation|could|would|might)\b|\bexpect/i
// Lower case only: "the three months ended May 3".
const MAY = /\bmay\b/
const QUARTER = /\b(three months|quarter|q[1-4])\b/i

function mdaSection(bl: Block[]): Section | null {
  const a = section(bl, /^(part i,? )?item\s*2[.:—–\s-]*(management.s discussion|$)/i, /^(part i,? )?item\s*3\b|^quantitative and qualitative|^part ii\b/i)
  if (a && a.n >= 5000) return a
  // JPM, CVX and others: "Item 2" is only a reference, the section has a named heading
  return section(bl, /^management.s discussion and analysis( of financial condition and results of operations)?\.?$/i,
    /^(quantitative and qualitative|controls and procedures|consolidated financial statements|financial statements|notes to (the )?consolidated|part ii\b|item\s*3\b|item\s*4\b|legal proceedings)/i) ?? a
}

/** Reason sentences of the MD&A, quarter sentences first. null: no section. */
export function mdaReasons(html: string): string[] | null {
  const bl = htmlBlocks(html), sec = mdaSection(bl)
  if (!sec) return null
  const all = bl.slice(sec.i + 1, sec.j).filter((b) => !b.table && b.text.length > 60)
    .flatMap((b) => b.text.split(/(?<!\b(?:U\.S|U\.K|Inc|Corp|Co|Ltd|No|vs|e\.g|i\.e|approx)\.)(?<=[.!?])\s+(?=[A-Z“"])/))
    .filter((t) => CAUSE.test(t) && MOVE.test(t) && METRIC.test(t) && !NOISE.test(t) && !MAY.test(t) && t.length <= 600)
  const unique = [...new Set(all)]
  return [...unique.filter((t) => QUARTER.test(t)), ...unique.filter((t) => !QUARTER.test(t))]
}

/**
 * For quote checks: unify apostrophes, quotes, dashes, marks and spacing. Double and single quotation marks become one
 * (a quote inside a quote turns "…" into '…'); list bullets, also the Symbol-font ones of SEC pages, become spaces (a model leaves them out).
 */
export const normQuote = (s: string) => s.normalize('NFKC').replace(/[\u00ad\u200b-\u200d\u2060\ufeff®™©]/g, '')
  .replace(/[•◦▪▫‣⁃●∙·\uf0a7\uf0b7]/g, ' ').replace(/[‘’‚‛ʼ′`´“”„‟″"]/g, "'").replace(/[‐‑‒–—―−]/g, '-').replace(/…/g, '...').replace(/\s+/g, ' ').trim().toLowerCase()
