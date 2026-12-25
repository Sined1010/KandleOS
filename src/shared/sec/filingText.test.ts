import test from 'node:test'
import assert from 'node:assert/strict'
import { quick } from '../testQuick.ts'
import { compareRisks, groupTitle, htmlBlocks, mdaReasons, normQuote, plausibleRisks, riskList, type Risk } from './filingText.ts'

// ~2 000 characters of plain risk text
const body = (k: number) => `<div>Risk text ${k}. ${'Our results could be harmed by events outside our control, including shifts in demand and competition. '.repeat(10)}</div>
<div>${'These events could also affect our suppliers, partners and customers in ways that are hard to predict. '.repeat(10)}</div>`
const bold = (s: string) => `<div><span style="font-weight:700;font-style:italic">${s}</span></div>`
const tenK = (heads: string[], { head = bold, toc = '' } = {}) => `<html><body>${toc}
${bold('Item 1A. Risk Factors')}
<div>The following risks could materially affect our business.</div>
${heads.map((h, k) => head(h) + body(k)).join('\n')}
${bold('Item 1B. Unresolved Staff Comments')}<div>None.</div></body></html>`
const sentences = Array.from({ length: 10 }, (_, k) => `The Company may lose market share number ${k} to new competitors in its markets`)

test('apple-like headings in bold italic', () => {
  const r = riskList(tenK(sentences), '10-K')
  assert.equal(r?.how, 'item')
  assert.deepEqual(r?.items.map((x) => x.head), sentences)
  assert.match(r!.items[0].body, /Risk text 0\./)
  assert.equal(plausibleRisks(r), true)
})

test('pfizer-like upper-case group heads fail the check', () => {
  const heads = ['MANAGED CARE TRENDS', 'PRICING AND REIMBURSEMENT', 'COMPETITIVE PRODUCTS', 'PATENT PROTECTION RISKS', 'REGULATORY MATTERS TODAY',
    'GLOBAL OPERATIONS RISKS', 'RESEARCH AND DEVELOPMENT', 'PRODUCT MANUFACTURING', 'CYBERSECURITY THREATS', 'LEGAL PROCEEDINGS RISKS']
  const r = riskList(tenK(heads), '10-K')
  assert.equal(r?.items.length, 10)
  assert.equal(plausibleRisks(r), false)
})

test('item 1a only in the table of contents and as a reference', () => {
  const toc = `<table><tr><td>Item 1A.</td><td>Risk Factors</td><td>27</td></tr><tr><td>Item 1B.</td><td>Unresolved Staff Comments</td><td>40</td></tr></table>`
  const html = `<html><body>${toc}
${bold('Risk Factors')}
${sentences.map((h, k) => bold(h) + body(k) + '<div>Table of Contents</div><div>12</div>').join('\n')}
${bold('Properties')}<div>We own our headquarters.</div>
<table><tr><td>Item 1A. Risk Factors</td><td>Pages 10-30</td></tr><tr><td>Item 1B. Unresolved Staff Comments</td><td>None</td></tr></table></body></html>`
  const r = riskList(html, '10-K')
  assert.equal(r?.how, 'name')
  assert.deepEqual(r?.items.map((x) => x.head), sentences)
  assert.ok(r!.items.every((x) => !/Table of Contents|Unresolved/.test(x.body)))
  assert.equal(plausibleRisks(r), true)
})

test('broken headings fail', () => {
  const heads = sentences.map((h, k) => (k < 3 ? 'and ' + h.toLowerCase() : h))
  const r = riskList(tenK(heads), '10-K')
  assert.equal(r?.items.length, 10)
  assert.equal(plausibleRisks(r), false)
})

test('bullet headings are not headings', () => {
  const r = riskList(tenK(sentences.map((h) => '• ' + h)), '10-K')
  assert.ok(r)
  assert.ok(r.items.length < 8)
  assert.equal(plausibleRisks(r), false)
  assert.equal(plausibleRisks(null), false)
})

test('20-F risk section between 3.D and item 4', () => {
  const html = tenK(sentences).replace('Item 1A. Risk Factors', 'D. Risk Factors').replace('Item 1B. Unresolved Staff Comments', 'Item 4. Information on the Company')
  assert.equal(riskList(html, '10-K'), null)
  assert.equal(plausibleRisks(riskList(html, '20-F')), true)
})

const risk = (head: string, text = head + ' ' + 'with a long explanation of what may happen. '.repeat(5)): Risk => ({ head, body: text })

test('group titles never count as new', () => {
  const old = [risk('Our stock price may be volatile and decline'), risk('We depend on a few large customers for revenue')]
  const now = [risk('Financial Risks', ''), risk('Risks Related to Our Industry', ''), ...old]
  const d = compareRisks(now, old)
  assert.deepEqual(d, { same: 2, reworded: [], added: [], dropped: [] })
})

test('a sentence heading ending in "risks" is a real risk, not a group title', () => {
  const real = risk('Commercial arrangements expose us to counterparty risks.')
  assert.ok(!groupTitle(real.head) && groupTitle('Financial Risks') && groupTitle('Risks Related to Our Business'))
  // The all-caps country is no pronoun; "us" in lower or title case still is.
  assert.ok(groupTitle('US Regulatory Risks') && !groupTitle('Our business exposes us to regulatory risks.') && !groupTitle('Our business exposes Us to risks.'))
  assert.deepEqual(compareRisks([real], []).added, [real])
  // A heading that names the section is no risk (Microsoft, Palantir, JPMorgan 10-K).
  for (const h of ['ITEM 1A. RISK FACTORS', 'Risk Factor Summary', 'The following discussion sets forth the material risk factors that could affect the Firm.']) assert.ok(groupTitle(h), h)
  for (const h of ['Changes in tax law could add new risk factors to our business and lower our results.', 'Climate change is a risk factor.', 'Our risk factors may change.']) assert.ok(!groupTitle(h), h)
})

test('reworded is found', () => {
  const old = [risk('We can lose key customers if our products fail to meet their changing needs'), risk('Our stock price may be volatile and decline')]
  const now = [risk('We could lose key customers if our products fail to meet their changing needs'), risk('Our stock price may be volatile and decline')]
  const d = compareRisks(now, old)
  assert.equal(d.same, 1)
  assert.deepEqual(d.reworded, [[old[0].head, now[0].head]])
  assert.deepEqual(d.added, [])
  assert.deepEqual(d.dropped, [])
})

test('new risk keeps its text', () => {
  const kept = risk('Our stock price may be volatile and decline')
  const fresh = risk('Export controls on advanced chips restrict our sales to certain regions', 'Governments have imposed new licensing rules on chips.')
  const gone = risk('A pandemic disrupted our supply chain and offices worldwide', 'Lockdowns closed factories.')
  const d = compareRisks([kept, fresh], [kept, gone])
  assert.deepEqual(d, { same: 1, reworded: [], added: [fresh], dropped: [gone.head] })
})

const tenQ = (item2: string, paras: string[]) => `<html><body>
<div><b>${item2}</b></div>
${paras.map((p) => `<p>${p}</p>`).join('\n')}
<table><tr><td>Net sales increased 8% compared to last year primarily due to higher comparable sales in the quarter.</td></tr></table>
<div><b>Item 3&#8212;Quantitative and Qualitative Disclosures About Market Risk</b></div>
<p>Net sales increased in the third quarter primarily due to higher prices compared to last year, which is out of the section.</p></body></html>`

test('mda: item 2 with an em dash', () => {
  const r = mdaReasons(tenQ('Item 2&#8212;Management&#8217;s Discussion and Analysis of Financial Condition and Results of Operations',
    ['Net sales increased 9% compared to last year, primarily due to higher comparable sales and new warehouses.']))
  assert.deepEqual(r, ['Net sales increased 9% compared to last year, primarily due to higher comparable sales and new warehouses.'])
})

test('quarter sentences first', () => {
  const nine = 'Net income for the first nine months increased compared to last year, primarily due to higher revenue from services.'
  const q = 'Net income in the third quarter increased compared to last year, primarily due to higher revenue from devices.'
  const q3 = 'Gross margin improved in Q3 compared to last year, driven by lower freight costs across all segments.'
  assert.deepEqual(mdaReasons(tenQ('Item 2. Management’s Discussion and Analysis', [`${nine} ${q}`, q3, nine])), [q, q3, nine])
})

test('tax rate and outlook sentences are left out', () => {
  const keep = 'Operating income increased compared to the prior year, primarily due to higher net sales in all regions.'
  const r = mdaReasons(tenQ('Item 2.', [
    'The effective tax rate increased compared to the prior year, primarily due to lower revenue from tax credits.',
    'We expect revenue to increase next year, primarily due to higher demand for our products and services.',
    'Revenue is expected to increase next year compared to this year, driven by higher demand for chips.',
    'Revenue could decline compared to this year, primarily due to lower demand for our products overall.',
    keep
  ]))
  assert.deepEqual(r, [keep])
})

test('mda: no sentence split after an abbreviation', () => {
  const a = 'Free cash flow decreased compared to prior year, primarily due to purchases of U.S. Treasury securities, partially offset by higher maturities.'
  const b = 'Revenue rose compared to last year, driven by approx. 8 new stores, e.g. in the Mid-West. Net income grew compared to last year, driven by lower costs at Acme Inc. and Beta Corp. in all regions.'
  const r = mdaReasons(tenQ('Item 2.', [`${a} Operating income increased compared to the prior year, primarily due to higher net sales in all regions.`, b]))
  assert.ok(r?.includes(a), JSON.stringify(r))
  assert.ok(r?.includes('Net income grew compared to last year, driven by lower costs at Acme Inc. and Beta Corp. in all regions.'), JSON.stringify(r))
})

test('a summary note is no risk entry', () => {
  const note = 'The above summary is subject in its entirety to the discussion of the risk factors set forth below.'
  const r = riskList(tenK([note, ...sentences]), '10-K')
  assert.deepEqual(r?.items.map((x) => x.head), sentences)
  assert.equal(riskList(tenK([note.replace('The above', 'The foregoing'), ...sentences]), '10-K')?.items.length, sentences.length)
})

test('no section → null', () => {
  assert.equal(mdaReasons('<html><body><p>Net sales increased primarily due to higher prices compared to last year.</p></body></html>'), null)
})

test('blocks: hidden parts dropped, entities decoded, broken entities harmless', () => {
  const b = htmlBlocks(`<ix:header><div>hidden facts</div></ix:header><div style="display:none">gone</div><script>x()</script>
<div><b>Bold &amp; lead text</b> and the rest&nbsp;&#8217;s here &#99999999; &#a; &bogus;</div><table><tr><td>cell</td></tr></table>`)
  assert.deepEqual(b.map((x) => x.text), ['Bold & lead text and the rest ’s here', 'cell'])
  assert.equal(b[0].lead, 'Bold & lead text')
  assert.equal(b[0].strong, false)
  assert.equal(b[0].table, false)
  assert.equal(b[1].table, true)
})

test('normQuote', () => {
  assert.equal(normQuote('„Company’s \u2011 results®“'), normQuote('"company\'s - results"'))
  assert.equal(normQuote('„Company’s \u2011 results®“'), "'company's - results'")
  assert.equal(normQuote('and •loss ‚zero-day‘ “x” \uf0b7a'), normQuote("and loss 'zero-day' 'x' a"))
  assert.equal(normQuote('Wait…  and\u00adsee'), 'wait... andsee')
})

test('mda: the month May is no "may": a quarter ending in May keeps its reasons', () => {
  const may = 'Net sales for the three months ended May 3, 2026 increased 5% compared to last year, primarily due to higher comparable sales.'
  const r = mdaReasons(tenQ('Item 2.', [may, 'Revenue may decline compared to this year, primarily due to lower demand for our products overall.']))
  assert.deepEqual(r, [may])
})

test('blocks: old reports write apostrophes and quotes as Windows codes (&#146;)', () => {
  const [b] = htmlBlocks('<p>The Company&#146;s &#147;core&#148; sales &#150; and &#x92;22&#129;</p>')
  assert.equal(b.text, 'The Company’s “core” sales – and ’22')
})

test('broken or endless SEC pages are read in one pass', () => {
  const N = 2_000_000
  for (const s of ['<!--', '<a ', '<', '<b>', '<p>Item 1A. Risk Factors</p>', '<p style="', '&#', 'x ']) quick(s, () => riskList(s.repeat(N / s.length), '10-K'))
  quick('one end for all', () => riskList('<'.repeat(4_000_000) + '>', '10-K'))
  quick('tags never closed', () => riskList('<b>'.repeat(300_000) + '</i>'.repeat(300_000), '10-K'))
  // An unclosed comment or tag is text, as before.
  assert.deepEqual(htmlBlocks('<p>a<!-- b</p>c <1 d').map((b) => b.text), ['a!-- b', 'c 1 d'])
})

test('more than 300 risks are no readable list; comparing 300 with 300 is quick', () => {
  const body = (i: number, k: number) => Array.from({ length: 250 }, (_, j) => `wort${(i * 7 + j * k) % 5000}`).join(' ')
  const risks = (n: number, k: number) => Array.from({ length: n }, (_, i) => ({ head: `We may lose customer number ${i * k} in the market`, body: body(i, k).slice(0, 1200) }))
  const list = (n: number) => {
    const items = risks(n, 3)
    return { items, chars: items.reduce((a, x) => a + x.body.length, 0), how: 'item' as const }
  }
  assert.deepEqual([300, 301].map((n) => plausibleRisks(list(n))), [true, false])
  quick('compare', () => compareRisks(risks(300, 3), risks(300, 11)))
})
