import test from 'node:test'
import assert from 'node:assert/strict'
import { parseForm4, sumForm4, type Form4, type Form4Row } from './form4.ts'

interface Tx { code?: string; day?: string; held?: string[]; nature?: string[]; date?: string[]; shares?: string; price?: string; notes?: string[]; derivative?: boolean }
interface Doc { type?: string; orig?: string; issuer?: string; owner?: string; plan?: string; remarks?: string; rel?: string; tx?: Tx[]; footnotes?: Record<string, string> }

const tx = (t: Tx) => {
  const tag = t.derivative ? 'derivativeTransaction' : 'nonDerivativeTransaction'
  const ids = (a?: string[]) => (a ?? []).map((n) => `<footnoteId id="${n}"/>`).join('')
  const notes = ids(t.notes)
  return `<${tag}><transactionCoding><transactionCode>${t.code ?? 'S'}</transactionCode></transactionCoding>
<transactionDate><value>${t.day ?? '2026-03-09'}</value>${ids(t.date)}</transactionDate>
<transactionAmounts><transactionShares><value>${t.shares ?? '100'}</value>${notes}</transactionShares>
<transactionPricePerShare><value>${t.price ?? '10'}</value></transactionPricePerShare></transactionAmounts><postTransactionAmounts><sharesOwnedFollowingTransaction><value>5</value>${ids(t.held)}</sharesOwnedFollowingTransaction></postTransactionAmounts><ownershipNature><directOrIndirectOwnership><value>D</value>${ids(t.nature)}</directOrIndirectOwnership></ownershipNature></${tag}>`
}
const doc = (d: Doc = {}) => `<?xml version="1.0"?><ownershipDocument><documentType>${d.type ?? '4'}</documentType>
${d.orig ? `<dateOfOriginalSubmission>${d.orig}</dateOfOriginalSubmission>` : ''}
<issuer><issuerCik>${d.issuer ?? '0000001234'}</issuerCik></issuer>
<reportingOwner><reportingOwnerId><rptOwnerCik>${d.owner ?? '0000777'}</rptOwnerCik><rptOwnerName>Jane Invented</rptOwnerName></reportingOwnerId>
<reportingOwnerRelationship>${d.rel ?? '<isDirector>0</isDirector><isOfficer>1</isOfficer>'}</reportingOwnerRelationship></reportingOwner>
${d.plan === undefined ? '' : `<aff10b5One>${d.plan}</aff10b5One>`}
<nonDerivativeTable>${(d.tx ?? [{}]).filter((t) => !t.derivative).map(tx).join('')}</nonDerivativeTable>
<derivativeTable>${(d.tx ?? []).filter((t) => t.derivative).map(tx).join('')}</derivativeTable>
<footnotes>${Object.entries(d.footnotes ?? {}).map(([id, s]) => `<footnote id="${id}">${s}</footnote>`).join('')}</footnotes>
${d.remarks === undefined ? '' : `<remarks>${d.remarks}</remarks>`}
</ownershipDocument>`

const parse = (d: Doc = {}, filed = '2026-03-10') => {
  const r = parseForm4(doc(d), '1234', filed)
  assert.ok(r && r !== 'other')
  return r
}
const f4 = (owner: string, rows: Partial<Form4Row>[], extra: Partial<Form4> = {}): Form4 => ({
  filed: '2026-03-10', owner, holder: false, plan: false,
  rows: rows.map((r) => ({ side: 'sell', day: '2026-03-09', shares: 100, price: 10, program: false, ...r })), ...extra,
})

test('a sale under a plan', () => {
  const want = [{ side: 'sell', day: '2026-03-09', shares: 100, price: 10, program: false }]
  for (const plan of ['1', 'true']) {
    const r = parse({ plan })
    assert.deepEqual(r.rows, want)
    assert.equal(r.plan, true)
    assert.equal(r.owner, '777')
    assert.equal(r.filed, '2026-03-10')
  }
  assert.equal(parse({ plan: '0' }).plan, false)
  assert.equal(parse({}).plan, null)
})

test('a sale whose box denies the plan its own text names: unknown, not "no plan"', () => {
  const says = (word: string) => `Sold in compliance with the owner's Rule ${word} trading plan.`
  for (const word of ['10b5-1', '10B5-1(c)', '10b5\u20111', '10b5&#8209;1', '10b-5-1', '10b5 1']) {
    assert.equal(parse({ plan: '0', tx: [{ code: 'P' }, { notes: ['F2'] }], footnotes: { F1: 'Other.', F2: says(word) } }).plan, null, word)
    assert.equal(parse({ plan: 'false', remarks: says(word) }).plan, null, word)
  }
  const footnotes = { F1: says('10b5-1'), F2: 'Reported under Rule 10b-5, 10% holder.' }
  // cited by nothing, or only by a purchase or an option row
  for (const tx of [[{}], [{ notes: ['F2'] }, { code: 'P', notes: ['F1'] }], [{}, { code: 'M', notes: ['F1'] }]]) assert.equal(parse({ plan: '0', tx, footnotes }).plan, false)
  // purchases change nothing, neither do a true or a missing box
  assert.equal(parse({ plan: '0', tx: [{ code: 'P', notes: ['F1'] }], footnotes, remarks: says('10b5-1') }).plan, false)
  assert.equal(parse({ plan: '1', tx: [{ notes: ['F1'] }], footnotes, remarks: says('10b5-1') }).plan, true)
  assert.equal(parse({ tx: [{ notes: ['F1'] }], footnotes }).plan, null)
  const contradicting = parse({ plan: '0', tx: [{ notes: ['F1'] }], footnotes })
  assert.equal(sumForm4([contradicting, f4('1', [{}], { plan: true })], true).planOnly, null)
})

test('awards, options, tax and gifts are no deals', () => {
  const rows = ['A', 'M', 'F', 'G', 'C'].map((code) => ({ code }))
  rows.push({ code: 'P', derivative: true } as never)
  assert.deepEqual(parse({ tx: rows }).rows, [])
})

test("a filing about another firm is 'other', broken text is null", () => {
  assert.equal(parseForm4(doc({ issuer: '0000009999' }), '1234', '2026-03-10'), 'other')
  assert.equal(parseForm4(doc(), '0001234', '2026-03-10') !== 'other', true)
  for (const bad of ['', 'garbage', '<ownershipDocument><documentType>4</documentType>', doc().replace(/<issuerCik>.*?<\/issuerCik>/, '')]) {
    assert.equal(parseForm4(bad, '1234', '2026-03-10'), null)
  }
  assert.equal(parseForm4(doc({ type: '4/A' }), '1234', '2026-03-10'), null)
  assert.equal(parseForm4(doc({ type: '4/A', orig: '2026-13-40' }), '1234', '2026-03-10'), null)
  // about another firm the missing day does not matter
  assert.equal(parseForm4(doc({ type: '4/A', issuer: '0000009999' }), '1234', '2026-03-10'), 'other')
  assert.equal(parseForm4(doc({ type: '3' }), '1234', '2026-03-10'), null)
  assert.equal(parseForm4(doc(), '1234', 'yesterday'), null)
  assert.equal(parse({ type: '4/A', orig: '2026-03-01' }).amends, '2026-03-01')
  // a missing or non-positive number of shares spoils the whole filing, a missing price only the price
  assert.equal(parseForm4(doc({ tx: [{ shares: '' }] }), '1234', '2026-03-10'), null)
  assert.equal(parseForm4(doc({ tx: [{ shares: '0' }] }), '1234', '2026-03-10'), null)
  assert.equal(parseForm4(doc({ tx: [{ shares: '1,000' }] }), '1234', '2026-03-10'), null)
  assert.equal(parse({ tx: [{ price: '0' }, { price: '' }] }).rows.map((r) => r.price).join(), ',')
})

test('a cut-off filing or a row without its closing tag is null', () => {
  const two = doc({ tx: [{ code: 'P' }, { code: 'S' }] })
  assert.ok(parseForm4(two, '1234', '2026-03-10') !== null)
  assert.equal(parseForm4(two.slice(0, two.indexOf('<derivativeTable>')), '1234', '2026-03-10'), null)
  assert.equal(parseForm4(two.slice(0, two.lastIndexOf('<transactionCoding>')), '1234', '2026-03-10'), null)
  const first = two.indexOf('</nonDerivativeTransaction>')
  const noClose = two.slice(0, first) + two.slice(first + '</nonDerivativeTransaction>'.length)
  assert.equal(parseForm4(noClose, '1234', '2026-03-10'), null)
  assert.equal(parseForm4(two.replace(/<\/nonDerivativeTransaction>(?![\s\S]*<\/nonDerivativeTransaction>)/, ''), '1234', '2026-03-10'), null)
})

test('many rows citing one huge footnote stay fast', () => {
  const t = Date.now()
  for (const code of ['P', 'S']) {
    const rows = Array.from({ length: 5000 }, () => ({ code, notes: ['F1'] }))
    const big = doc({ plan: '0', tx: rows, footnotes: { F1: 'x'.repeat(2e6) } })
    const r = parseForm4(big, '1234', '2026-03-10')
    assert.ok(r && r !== 'other' && r.rows.length === 5000)
  }
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`)
})

test('a holder above 10 percent is only one who is neither director nor officer', () => {
  assert.equal(parse({ rel: '<isTenPercentOwner>1</isTenPercentOwner><isDirector>0</isDirector>' }).holder, true)
  assert.equal(parse({ rel: '<isTenPercentOwner>1</isTenPercentOwner><isOfficer>true</isOfficer>' }).holder, false)
})

test('the footnote of the row decides about the programme', () => {
  const footnotes = { F1: 'Shares bought under the Employee Stock Purchase Plan.', F2: 'Own purchase plan of the owner.' }
  const r = parse({ tx: [{ code: 'P', notes: ['F1'] }, { code: 'P', notes: ['F2'] }, { code: 'P' }], footnotes })
  assert.deepEqual(r.rows.map((x) => x.program), [true, false, false])
  assert.equal(parse({ tx: [{ code: 'P', notes: ['F9', 'F3'] }], footnotes: { F3: 'dividend\n reinvestment' } }).rows[0].program, true)
})

test('only a note on the purchase itself makes a programme row', () => {
  const footnotes = { F1: 'Amount increased due to dividend reinvestment.' }
  const prog = (t: Tx) => parse({ tx: [t], footnotes }).rows[0].program
  assert.equal(prog({ code: 'S', held: ['F1'] }), false) // Duke: note on the holdings after the sale
  assert.equal(prog({ code: 'S', notes: ['F1'] }), false) // a sale is never a programme row
  assert.equal(prog({ code: 'P', held: ['F1'] }), false)
  assert.equal(prog({ code: 'P', nature: ['F1'] }), false)
  assert.equal(prog({ code: 'P', date: ['F1'] }), true)
  assert.equal(prog({ code: 'P', notes: ['F1'] }), true)
  // an unclosed holdings block does not throw
  const cutOff = doc({ tx: [{ code: 'P', date: ['F1'] }], footnotes }).replace('</postTransactionAmounts>', '')
  const r = parseForm4(cutOff, '1234', '2026-03-10')
  assert.ok(r && r !== 'other')
  assert.deepEqual(r.rows, [{ side: 'buy', day: '2026-03-09', shares: 100, price: 10, program: true }])
})

test('broken text of 5 MB returns fast', () => {
  const t = Date.now()
  for (const piece of ['<nonDerivativeTransaction>', '<footnote id="F1">', '<value>', '<footnoteId ']) {
    assert.equal(parseForm4(piece.repeat(Math.ceil(5e6 / piece.length)), '1234', '2026-03-10'), null)
    // the same junk inside a row, where every row check has to scan it
    const inRow = doc({ tx: [{ code: 'P', notes: ['F1'] }] }).replace('<footnoteId id="F1"/>', piece.repeat(Math.ceil(5e6 / piece.length)))
    assert.ok(parseForm4(inRow, '1234', '2026-03-10') !== 'other')
  }
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`)
})

test('people are counted, not rows', () => {
  const s = sumForm4([f4('1', [{}, {}]), f4('1', [{}]), f4('2', [{}, {}])], true)
  assert.equal(s.sellers, 2)
  assert.equal(s.sold, 5 * 1000)
  assert.equal(sumForm4([f4('1', [{}]), f4('2', [{}])], true).sellers, 2)
  assert.equal(s.buyers, 0)
})

test('planOnly counts only people whose sales all ran under a plan', () => {
  const a = f4('1', [{}], { plan: true })
  const b1 = f4('2', [{}], { plan: true }), b2 = f4('2', [{}], { plan: false })
  const c = f4('3', [{}], { plan: null })
  const buyer = f4('4', [{ side: 'buy' }], { plan: false })
  assert.equal(sumForm4([a, b1, b2], true).planOnly, 1)
  assert.equal(sumForm4([a, b1, b2, buyer], true).planOnly, 1)
  assert.equal(sumForm4([a, b1, b2, c], true).planOnly, null)
  // a correction holding only options never influences it
  assert.equal(sumForm4([a, f4('1', [], { plan: null, amends: '2026-03-01' })], true).planOnly, 1)
})

test('a correction never removes a person', () => {
  const s = sumForm4([f4('1', [{}]), f4('1', [], { amends: '2026-03-10', filed: '2026-03-12' })], true)
  assert.equal(s.sellers, 1)
  assert.equal(s.sold, 1000)
})

test('a correction of a sale leaves the people and drops the sum', () => {
  const s = sumForm4([f4('1', [{}]), f4('1', [{ shares: 90 }], { amends: '2026-03-10' }), f4('2', [{ side: 'buy' }])], true)
  assert.equal(s.sellers, 1)
  assert.equal(s.sold, null)
  assert.equal(s.bought, 1000)
})

test('the latest trade of each side: by day, not by order; unknown as soon as one filing leaves it open', () => {
  const last = (l: Form4[]) => { const s = sumForm4(l, false); return [s.lastBuy, s.lastSell] }
  const day = (d: string | null, side: 'buy' | 'sell' = 'sell') => ({ side, day: d })
  assert.deepEqual(last([f4('1', [day('2026-03-05'), day('2026-02-01', 'buy')]), f4('2', [day('2026-03-02')])]), ['2026-02-01', '2026-03-05'])
  assert.deepEqual(last([f4('1', [day('2026-03-05')]), f4('2', [day(null)])]), [null, null])
  assert.deepEqual(last([f4('1', [day('2026-03-05')]), f4('1', [day('2026-03-04')], { amends: '2026-03-10' })]), [null, null])
  // a programme purchase is no purchase here either
  assert.deepEqual(last([f4('1', [{ ...day('2026-03-05', 'buy'), program: true }])]), [null, null])
  // a day that is missing, broken or after the filing is unknown; the filing itself stays readable
  assert.deepEqual(parse({ tx: [{ day: '' }, { day: '2026-13-01' }, { day: '2026-03-11' }, { day: '2026-03-10' }] }).rows.map((r) => r.day), [null, null, null, '2026-03-10'])
})

test('programme purchases are left out and named', () => {
  const s = sumForm4([f4('1', [{ side: 'buy', program: true }])], true)
  assert.deepEqual([s.buyers, s.program, s.bought], [0, true, 0])
  assert.equal(sumForm4([f4('1', [{ side: 'buy' }], { plan: true, holder: true })], true).planBuys, true)
  assert.equal(sumForm4([f4('1', [{ side: 'buy' }], { plan: true, holder: true })], true).holders, true)
  assert.equal(sumForm4([f4('1', [{}], { holder: true, plan: false }), f4('2', [], { holder: true })], true).holders, true)
  assert.equal(sumForm4([f4('2', [], { holder: true })], true).holders, false)
})

test('no sum without a price or outside USD', () => {
  const rows = [f4('1', [{ price: null }]), f4('2', [{ side: 'buy' }])]
  const s = sumForm4(rows, true)
  assert.deepEqual([s.sold, s.bought, s.sellers, s.buyers], [null, 1000, 1, 1])
  const n = sumForm4(rows, false)
  assert.deepEqual([n.sold, n.bought, n.sellers, n.buyers], [null, null, 1, 1])
})
