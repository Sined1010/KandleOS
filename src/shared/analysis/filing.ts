// Risk factors of the newest annual report against the prior year, on the fact sheet: counts as facts, headings and
// new texts as framed excerpts (foreign text, never in `notes`).
import type { FiledRisks, SecRisks } from '../../data/sec/filing.ts'
import type { Risk } from '../sec/filingText.ts'
import { t } from '../i18n.ts'
import { compareRisks, groupTitle } from '../sec/filingText.ts'
import { isGap, type Gap } from './asof.ts'
import { addFact, readingText, type FactSheet } from './facts.ts'

const LONG_MAX = 12_000
const SHORT_MAX = 2_500
/** The rating's main risks with the first sentences of their text: how many, and the characters per text. */
export const CORE_RISKS = 4
export const CORE_MAX = 350

// A sentence ends at . ! ? before a capital; "U.S." or "Inc." end none.
const SENTENCE_END = /(?<!\b[A-Z]|\b(?:Inc|Corp|Co|Ltd|No|vs|e\.g|i\.e))[.!?]["”’)]?(?=\s+["“‘(]?[A-Z])/g

/** The text up to `max` characters, cut after the last whole sentence (one past half of it), else after a whole word; marked when cut. */
export function firstSentences(text: string, max: number): string {
  const line = readingText(text, Number.MAX_SAFE_INTEGER)
  if (line.length <= max) return line
  const ends = [...line.slice(0, max + 1).matchAll(SENTENCE_END)].map((m) => m.index + m[0].length).filter((i) => i <= max)
  const end = ends.at(-1)
  const cut = end !== undefined && end > max / 2 ? end : line.lastIndexOf(' ', max)
  return `${line.slice(0, cut > 0 ? cut : max).trimEnd()} [${t('gekürzt')}]`
}

/**
 * The rating's concrete sentences (stage 2-6): sentences that name courts, laws, authorities, countries or partners say
 * what a risk is about; the first sentences of a risk text are mostly general. `repeat` lowers each further sentence of
 * the same risk (a soft limit), `minSentences` concrete ones or the core sentences stand instead.
 * The report's first `lead` risks always come with their full heading, and their first sentence where there is room: they carry the core business
 * (oil price, production, competition), which names nothing concrete.
 */
export const CONCRETE = { lead: 2, max: 4000, headMax: 100, repeat: 0.85, minScore: 6, minSentences: 3, sentenceMax: 900 }
// A page footer of the filing ("Apple Inc. | 2026 Form 10-K | 6") is no text.
const FOOTER = /^[^\n|]*\|\s*\d{4}\s+Form\s+(?:10-K|20-F|40-F)\s*\|\s*\d+\s*$/gm
// A sentence that points back ("Following an appeal of that order") needs the one before it.
const BACK_REF = /^(?:Following|In connection with|This|That|These|Those|Such|As a result|Accordingly)\b|\b(?:that order|this finding|the decision)\b/
// Capitalized words that name nothing in particular; kept short on purpose, no topic words.
const PLAIN = new Set(['The', 'A', 'An', 'In', 'For', 'If', 'As', 'Any', 'These', 'This', 'Such', 'There', 'It', 'Its', 'We', 'Our', 'However', 'Additionally', 'Further', 'Although', 'While', 'Company', 'Firm', 'U.S', 'United', 'States', 'Board', 'Item', 'Part', 'Form', 'Risk', 'Factors', 'Annual', 'Report', 'Parent', 'Inc', 'Corp', 'Corporation', 'LLC', 'N.A', 'Ltd', 'Co', 'Holdings', 'Group', 'plc'])
const POINTER = /\bNotes? \d+\b|\bpages? \d+(?: through| to|-|–)\s*\d+|\bPart [IV]+, Item \d+|\bItem \d+[A-Z]?\b/
const SUFFIX = /^(?:inc|corp|corporation|co|ltd|llc|holdings|group|plc|the|n\.?a|ag|se|sa|nv)$/i

// SENTENCE_END never ends after "U.S." (it keeps "U.S. District Court"); before a usual sentence start it does.
const ABBREV_END = /(?<=\b(?:[A-Z]\.){2,})\s+(?=(?:The|This|These|Those|Such|In|For|If|As|A|An|Any|It|Its|We|Our|There|However|Additionally|Further|Although|While|Many|Some)\s)/

/** The sentences of one risk text by paragraph, without page footers. */
export const paragraphs = (body: string): string[][] =>
  body.replace(FOOTER, '').split(/\n+/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean)
    .map((p) => p.split(new RegExp(`(?<=${SENTENCE_END.source})\\s+`)).flatMap((x) => x.split(ABBREV_END)).map((x) => x.trim()).filter(Boolean))

const wordsOf = (x: string): Set<string> => new Set(x.toLowerCase().match(/[a-z]{3,}/g) ?? [])
/** Nearly the same sentence: most words of the shorter one are in the other. */
const alike = (a: Set<string>, b: Set<string>): boolean => {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a]
  return small.size > 0 && [...small].filter((w) => big.has(w)).length >= 0.8 * small.size
}

/** The words of a firm's name that may not count as names in its own risk texts. */
const ownWords = (name: string): string[] => name.split(/[\s,.&]+/).filter((w) => w.length >= 3 && !SUFFIX.test(w)).map((w) => w.toLowerCase())

/** How concretely a sentence names things: defined terms in brackets weigh most, then names; the firm's own name counts nothing. */
export function concreteScore(sentence: string, own: string[]): number {
  // A pointer to another part of the report ("see Note 17", "on pages 36 through 37", "Item 7") names nothing of the risk.
  if (POINTER.test(sentence)) return 0
  const mine = own.map((w) => w.toLowerCase())
  const joined = mine.join('')
  // Whole words only ("Energy", not "Energy" inside another name), or the name written together ("JPMorganChase").
  // Letters only, so "Coca-Cola" is the firm's name too.
  const low = (w: string) => w.toLowerCase().replace(/[^a-z]/g, '')
  const isOwn = (w: string) => { const l = low(w); return mine.includes(l) || (mine.length > 1 && l.length > mine[0].length && joined.startsWith(l)) }
  // The firm itself: its name from the first word on ("Duke Energy Carolinas") or written together; "International Emergency …" at IBM is not.
  const isFirm = (r: string[]) => { const a = low(r[0]); return a === mine[0] ? mine.length === 1 || low(r[1] ?? '') === mine[1] : isOwn(r[0]) && !mine.includes(a) }
  let score = 3 * (sentence.match(/\((?:the )?["“][^”"]{2,40}["”]\)/g)?.length ?? 0)
  // A run that starts with the firm's name ("JPMorgan Chase Bank") is the firm itself; elsewhere only its own words drop out
  // ("Federal Energy Regulatory Commission" at Duke Energy keeps three). The sentence's first word scores nothing but tells where a run starts.
  let run: string[] = []
  let lead = false
  const close = () => {
    const i = run.findIndex((w) => !PLAIN.has(w))
    if (i >= 0 && !isFirm(run.slice(i))) score += run.filter((w, k) => !(lead && k === 0) && !PLAIN.has(w) && !isOwn(w)).length
    run = []
  }
  for (const [j, raw] of sentence.split(/\s+/).entries()) {
    const w = raw.replace(/^[(“"‘]+/, '').replace(/[,;:.)”"’]+$/, '').replace(/’s$/, '')
    if (/^[A-Z][A-Za-z.&-]*$/.test(w) && w.length > 1) { if (!run.length) lead = j === 0; run.push(w) }
    else close()
    if (/[,;:)]$/.test(raw)) close()
  }
  close()
  if (/^(?:For example|In particular|Specifically)\b/.test(sentence)) score += 2
  return score
}

/** The concrete sentences of a risk list (group titles already out) as one excerpt, or null when too few are concrete. */
export function concreteExcerpt(items: Risk[], o: { own: string; isNew: Set<string>; max?: number }): string | null {
  const max = o.max ?? CONCRETE.max
  const own = ownWords(o.own)
  type C = { r: number; at: number; idx: number[]; v: number }
  const texts = items.map((x) => paragraphs(x.body))
  const flat = texts.map((ps) => ps.flat())
  const all: C[] = texts.flatMap((ps, r) => {
    let at = 0
    return ps.flatMap((sents) => sents.map((sent, i) => {
      const c = { r, at, idx: i > 0 && BACK_REF.test(sent) ? [at - 1, at] : [at], v: sent.length > CONCRETE.sentenceMax ? 0 : concreteScore(sent, own) }
      at++
      return c
    }))
  })
  // Read once for each sentence: a report may have thousands.
  const known = flat.map((sents) => sents.map(wordsOf))
  const picked: C[] = []
  const lead = items.slice(0, CONCRETE.lead).map((_, r) => r)
  const render = (): string => {
    const by = new Map<number, Set<number>>()
    for (const c of picked) { const set = by.get(c.r) ?? by.set(c.r, new Set()).get(c.r)!; for (const i of c.idx) set.add(i) }
    return [...by].sort((a, b) => a[0] - b[0]).map(([r, set]) => {
      const head = items[r].head.trim()
      const cut = head.length > CONCRETE.headMax && !lead.includes(r) ? `${head.slice(0, head.lastIndexOf(' ', CONCRETE.headMax)).trimEnd()} [${t('gekürzt')}]` : head
      const text = [...set].sort((a, b) => a - b).map((i) => flat[r][i]).join(' ')
      return `R${r + 1}. ${cut}${text ? `: ${text}` : ''}`
    }).join(' ')
  }
  // The first that does not fit ends the excerpt: a larger limit never drops a sentence a smaller one had.
  let full = false
  const within = (c: C, room: number): boolean => { picked.push(c); const ok = render().length <= room; picked.pop(); return ok }
  const fits = (c: C): boolean => { if (full || !within(c, max)) { full = true; return false } picked.push(c); return true }
  // The first risks of the report with their first sentence, whatever it scores; the heading alone when the sentence is
  // already taken or would leave less than two thirds of the room for the concrete sentences.
  for (const r of lead) {
    const first = all.find((c) => c.r === r && c.at === 0)
    const taken = picked.flatMap((c) => c.idx.map((i) => known[c.r][i]))
    const ok = first && !taken.some((w) => alike(w, known[r][0])) && within(first, max / 3)
    if (!fits(ok ? first : { r, at: -1, idx: [], v: 0 })) break
  }
  // Then new risks: the best sentence of each of the first two, whatever it scores.
  for (const r of items.flatMap((x, i) => (o.isNew.has(x.head) && !lead.includes(i) ? [i] : [])).slice(0, 2)) {
    const best = all.filter((c) => c.r === r).sort((a, b) => b.v - a.v || a.at - b.at)[0]
    if (best && !fits(best)) break
  }
  const count = (r: number) => picked.filter((c) => c.r === r && c.idx.length).length
  // A sentence two risks share, word for word or nearly, is taken once. Once out it stays out, so each pick is compared once.
  const without = (list: C[], taken: C[]): C[] => {
    const sets = taken.flatMap((c) => c.idx.map((i) => known[c.r][i]))
    return list.filter((c) => !taken.includes(c) && !sets.some((w) => alike(w, known[c.r][c.at])))
  }
  let left = without(all.filter((c) => c.v >= CONCRETE.minScore), picked)
  for (;;) {
    const next = left.map((c) => ({ c, e: c.v * CONCRETE.repeat ** count(c.r) })).sort((a, b) => b.e - a.e || a.c.r - b.c.r || a.c.at - b.c.at)[0]
    if (!next || !fits(next.c)) break
    left = without(left, [next.c])
  }
  if (picked.filter((c) => c.v >= CONCRETE.minScore).length < CONCRETE.minSentences) return null
  return readingText(render(), max)
}

export function fillFiling(s: FactSheet, r: SecRisks | Gap, o: { short?: boolean; own?: string }): void {
  if (isGap(r)) { s.gaps.push(r); return }
  const { old } = r
  if (r.firm) s.notes.push(t('Name laut SEC: {name}', { name: r.firm }))
  const now = { ...r.now, items: r.now.items.filter((x) => !groupTitle(x.head)) }
  const what = t('Risiken im Jahresbericht')
  const src = (f: FiledRisks): string => t('SEC ({form} vom {filed})', { form: f.form, filed: f.filed })
  // The rating (short) gets no counts: "27 risks, 0 new, 0 dropped" was filler in its reports (20.12.).
  const fact = (label: string, value: number, f: FiledRisks): void => void (o.short || addFact(s, { label, value, unit: 'count', source: src(f), date: f.filed }))
  const excerpt = (title: string, text: string): void => void (s.reading ??= []).push({ title, text, source: src(now), date: now.filed })
  fact(what, now.items.length, now)
  // The rating names the main risks with their first sentences: the headings alone often miss what the risk is about.
  const core = (first: Set<string>[]): void => {
    const rank = (head: string): number => { const i = first.findIndex((set) => set.has(head)); return i < 0 ? first.length : i }
    // The report's first risks always: they carry the core business.
    const picked = now.items.map((x, i) => ({ ...x, n: i + 1 })).sort((a, b) => (a.n <= CONCRETE.lead ? -1 : rank(a.head)) - (b.n <= CONCRETE.lead ? -1 : rank(b.head)) || a.n - b.n).slice(0, CORE_RISKS)
    if (!picked.length) return
    // The texts share the room the headings leave, so long first headings never cut off a later risk's text.
    const heads = picked.map((x) => `R${x.n}. ${readingText(x.head, Number.MAX_SAFE_INTEGER)}`)
    const text = Math.min(CORE_MAX, Math.floor((SHORT_MAX - heads.join(' ').length) / picked.length) - `:  [${t('gekürzt')}]`.length)
    // Below a few words the heading stands alone.
    excerpt(t('Wichtigste Risiken (Kernsätze)'), readingText(picked.map((x, i) => (text >= 40 ? `${heads[i]}: ${firstSentences(x.body, text)}` : heads[i])).join(' '), SHORT_MAX))
    // In words: a digit in a note would be copied without an id; "vier" is CORE_RISKS.
    s.notes.push(first.length ? t('Wichtigste Risiken: die ersten zwei des Berichts, dann neue, dann umformulierte, dann in der Reihenfolge des Berichts; höchstens vier') : t('Wichtigste Risiken: in der Reihenfolge des Berichts; höchstens vier'))
  }
  // The concrete sentences, else the core sentences as before.
  const concrete = (isNew: Set<string>): boolean => {
    const x = concreteExcerpt(now.items, { own: o.own ?? '', isNew })
    if (!x) return false
    excerpt(t('Wichtigste Risiken (konkrete Sätze)'), x)
    s.notes.push(t('Wichtigste Risiken: die ersten zwei des Berichts mit voller Überschrift, ihr erster Satz nur wenn Platz ist, dann neue Risiken, dann Sätze mit Namen von Gerichten, Gesetzen, Behörden, Ländern und Partnern'))
    return true
  }
  if (isGap(old)) { s.gaps.push(old); if (o.short) { if (!concrete(new Set())) core([]) } else excerpt(t('Risiken im Jahresbericht (Überschriften)'), readingText(now.items.map((x, i) => `R${i + 1}. ${x.head}`).join('; '), LONG_MAX)); return }
  const d = compareRisks(now.items, old.items)
  fact(t('davon neu'), d.added.length, now)
  fact(t('gestrichen'), d.dropped.length, old)
  fact(t('umformuliert'), d.reworded.length, now)
  const isNew = new Set(d.added.map((x) => x.head)), isReworded = new Set(d.reworded.map((x) => x[1]))
  const gone = d.dropped.length ? readingText(`${t('Gestrichen:')} ${d.dropped.join('; ')}`, LONG_MAX) : ''
  if (o.short) {
    const text = [...d.added.map((x) => `${t('neu')}: ${x.head}`), gone].filter(Boolean).join(' ')
    if (text) excerpt(t('Risiken im Jahresbericht: neu und gestrichen'), readingText(text, SHORT_MAX))
    // Without counts the sheet says it in words; else the selection note's "then new risks" reads as if some were new.
    else s.notes.push(t('Gegen das Vorjahr: keine neuen und keine gestrichenen Risiken'))
    if (!concrete(isNew)) core([isNew, isReworded])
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
