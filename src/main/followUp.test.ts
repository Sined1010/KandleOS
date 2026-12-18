import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../shared/i18n.ts'
import type { Daily } from '../shared/analysis/asof.ts'
import { newSheet, type FactSheet } from '../shared/analysis/facts.ts'
import { FOLLOW_UP } from '../shared/analysis/tools.ts'
import type { EventsResult } from '../shared/events.ts'
import { followUp, type FollowUpDeps } from './followUp.ts'
import type { ChatMessage, ToolCall, ToolStep } from './llm.ts'

setLang('de')
const NOW = Date.UTC(2026, 11, 10, 12) // ms
const AS_OF = NOW / 1000
const daily = (symbol: string, k = 1): Daily => ({
  symbol,
  candles: Array.from({ length: 400 }, (_, i) => {
    const close = 100 + 10 * k * Math.sin(i / 9) + i * 0.05 + (i % 7)
    return { time: (Math.floor(AS_OF / 86400) - 400 + i) * 86400, open: close, high: close, low: close, close, volume: 1 }
  }),
  currency: 'USD',
  source: 'Alpaca'
})
const NEWS: EventsResult = {
  deals: [],
  filings: [],
  news: [{ time: AS_OF - 86400, headline: 'Apple rises', source: 'Reuters', url: 'https://example.com' }],
  notes: [],
  source: 'Finnhub',
  fetchedAt: 0
}
const call = (name: string, args: unknown): ToolCall => ({ name, args })
const answer = (calls: ToolCall[], tokens = 100): ToolStep => ({ calls, text: calls.length ? '' : 'DONE', stop: calls.length ? 'tools' : 'end', tokensIn: tokens, tokensOut: 10 })

type Script = (ToolStep | Error)[]
function deps(script: Script | ((n: number) => ToolStep), over: Partial<FollowUpDeps> = {}) {
  const asked: ChatMessage[][] = []
  const dailies: string[] = []
  const d: FollowUpDeps & { asked: ChatMessage[][]; dailies: string[] } = {
    asked,
    dailies,
    ask: async (messages) => {
      asked.push(messages)
      const next = typeof script === 'function' ? script(asked.length) : (script[asked.length - 1] ?? answer([]))
      if (next instanceof Error) throw next
      return next
    },
    daily: async (symbol) => {
      dailies.push(symbol)
      return daily(symbol, 2)
    },
    events: async () => NEWS,
    now: () => NOW,
    cancelled: () => false,
    local: false,
    ...over
  }
  return d
}
const sheet = (symbols = ['AAPL'], method: FactSheet['method'] = 'risk') => newSheet(method, symbols, AS_OF, 'de')
const loaded = () => new Map([['AAPL', daily('AAPL')]])

test('followUp adds a peer and stops on DONE', async () => {
  const s = sheet()
  const d = deps([answer([call('peer', { symbol: 'MSFT' })])])
  const r = await followUp(s, loaded(), d)
  assert.equal(d.asked.length, 2)
  assert.equal(r.calls[0].outcome, 'added')
  assert.equal(r.calls[0].args, 'MSFT')
  assert.ok(r.calls[0].ids.length > 0)
  assert.deepEqual(r.calls[0].ids, s.facts.map((f) => f.id))
  assert.equal(r.added, 1)
  assert.equal(r.stopped, undefined)
  assert.deepEqual(r.tokens, { in: 200, out: 20 })
  const user = d.asked[1].filter((m) => m.role === 'user')
  assert.equal(user.length, 1)
  assert.match(user[0].content, /Already asked:[\s\S]*peer\(MSFT\)/)
  assert.match(d.asked[0][1].content, /Already asked:\n- nothing yet/)
  assert.match(d.asked[0][0].content, /DONE/)
})

test('followUp never fetches a refused call', async () => {
  const d = deps([answer([call('peer', { symbol: '../x' }), call('return_between', { symbol: 'AAPL', from: '2026-11-01', to: '2026-12-11' })])])
  const r = await followUp(sheet(), loaded(), d)
  assert.deepEqual(d.dailies, [])
  assert.deepEqual(r.calls.map((c) => c.outcome), ['refused', 'refused'])
  assert.equal(r.calls[1].reason, 'Datum nach dem Stichtag')
})

test('followUp answers a repeat without fetching', async () => {
  const d = deps([answer([call('peer', { symbol: 'MSFT' })]), answer([call('peer', { symbol: 'msft' })])])
  const r = await followUp(sheet(), loaded(), d)
  assert.deepEqual(d.dailies, ['MSFT'])
  assert.deepEqual(r.calls.map((c) => c.outcome), ['added', 'repeat'])
})

test('followUp cuts extra calls per step', async () => {
  const d = deps([answer(['MSFT', 'NVDA', 'TSLA', 'AMD', 'INTC'].map((symbol) => call('peer', { symbol })))])
  const r = await followUp(sheet(), loaded(), d)
  assert.deepEqual(d.dailies, ['MSFT', 'NVDA', 'TSLA'])
  assert.deepEqual(r.calls.map((c) => c.outcome), ['added', 'added', 'added', 'limit', 'limit'])
})

test('followUp stops after 8 steps', async () => {
  const d = deps(() => answer([call('news', { symbol: 'AAPL' })]))
  const r = await followUp(sheet(), loaded(), d)
  assert.equal(d.asked.length, FOLLOW_UP.steps)
  assert.match(r.stopped ?? '', /Grenze/)
  assert.deepEqual(r.calls.map((c) => c.outcome), ['added', ...Array(7).fill('repeat')])
})

test('followUp stops on the token budget', async () => {
  const d = deps(() => answer([call('news', { symbol: 'AAPL' })], 40_000))
  const r = await followUp(sheet(), loaded(), d)
  // A second step of the same size would pass the budget: it is not asked.
  assert.equal(d.asked.length, 1)
  assert.ok(r.tokens.in + r.tokens.out <= FOLLOW_UP.tokens)
  assert.match(r.stopped ?? '', /Grenze/)
})

test('a step cut off by the length limit ends the follow-up with a note', async () => {
  const d = deps([{ calls: [], text: '', stop: 'length', tokensIn: 100, tokensOut: FOLLOW_UP.maxTokens }])
  const r = await followUp(sheet(), loaded(), d)
  assert.equal(d.asked.length, 1)
  assert.equal(r.stopped, 'Nachholen abgebrochen: Antwort zu lang')
  assert.equal(r.tokens.out, FOLLOW_UP.maxTokens)
})

test('followUp stops on the deadline', async () => {
  let clock = NOW
  const d = deps(
    () => {
      clock += FOLLOW_UP.totalMs.cloud
      return answer([call('news', { symbol: 'AAPL' })])
    },
    { now: () => clock }
  )
  const r = await followUp(sheet(), loaded(), d)
  assert.equal(d.asked.length, 1)
  assert.match(r.stopped ?? '', /Grenze/)
})

test('followUp keeps the sheet when ask throws', async () => {
  const s = sheet()
  const d = deps([answer([call('peer', { symbol: 'MSFT' })]), new Error('OpenAI HTTP 500: busy')])
  const r = await followUp(s, loaded(), d)
  assert.ok(s.facts.length > 0)
  assert.match(r.stopped ?? '', /^Nachholen abgebrochen: OpenAI HTTP 500/)
  assert.ok(!JSON.stringify(s).includes('busy'))
})

test('followUp rolls back a failed peer', async () => {
  const s = sheet()
  const d = deps([answer([call('peer', { symbol: 'MSFT' })])], {
    daily: async () => {
      throw new Error('offline')
    }
  })
  const r = await followUp(s, loaded(), d)
  assert.equal(r.calls[0].outcome, 'failed')
  assert.equal(r.calls[0].reason, 'Keine Kurse für diesen Wert')
  assert.equal(s.facts.length, 0)
  assert.equal(r.added, 0)
})

test('followUp says a missing news source is not none', async () => {
  const s = sheet()
  const d = deps([answer([call('news', { symbol: 'AAPL' })])], { events: async () => ({ deals: [], filings: [], news: [], notes: [], fetchedAt: 0 }) })
  const r = await followUp(s, loaded(), d)
  assert.equal(r.calls[0].outcome, 'none')
  assert.equal(r.calls[0].reason, 'Schlagzeilen-Quelle nicht verfügbar')
  assert.ok(!s.notes.some((n) => n.includes('Keine Schlagzeilen')))
})

test('followUp lets a cancel through', async () => {
  let asked = 0
  const d = deps([answer([call('news', { symbol: 'AAPL' })]), answer([])], { cancelled: () => asked > 0 })
  const ask = d.ask
  d.ask = (m, ms) => (asked++, ask(m, ms))
  await assert.rejects(followUp(sheet(), loaded(), d), /Analyse abgebrochen/)
})

test('return_between on a value without prices', async () => {
  const d = deps([answer([call('return_between', { symbol: 'MSFT', from: '2026-11-01', to: '2026-12-01' })])])
  const r = await followUp(sheet(['AAPL', 'MSFT'], 'compare'), loaded(), d)
  assert.equal(r.calls[0].outcome, 'none')
  assert.equal(r.calls[0].reason, 'Keine Kurse für diesen Wert')
  assert.equal(r.calls[0].args, 'MSFT 2026-11-01…2026-12-01')
})

test('return_between on an added peer', async () => {
  const s = sheet()
  const d = deps([answer([call('peer', { symbol: 'MSFT' }), call('return_between', { symbol: 'MSFT', from: '2026-11-02', to: '2026-12-01' })])])
  const r = await followUp(s, loaded(), d)
  assert.deepEqual(r.calls.map((c) => c.outcome), ['added', 'added'])
  assert.deepEqual(d.dailies, ['MSFT'])
})

test('followUp passes no outside error text into the sheet', async () => {
  const s = sheet()
  const d = deps([answer([call('news', { symbol: 'AAPL' })])], {
    events: async () => {
      throw new Error('ENOENT C:\\Users\\x\\events.json')
    }
  })
  const r = await followUp(s, loaded(), d)
  assert.equal(r.calls[0].outcome, 'failed')
  assert.equal(r.calls[0].reason, 'Abruf fehlgeschlagen')
  const text = JSON.stringify([s.notes, s.gaps, r.calls.map((c) => c.reason)])
  assert.ok(!text.includes('Users'))
})

test('the user message has one "Already asked" heading', async () => {
  const d = deps([answer([call('peer', { symbol: 'MSFT' })])])
  await followUp(sheet(), loaded(), d)
  for (const m of d.asked) assert.equal(m[1].content.match(/Already asked|Schon gefragt/g)?.length, 1, m[1].content)
  assert.match(d.asked[0][1].content, /Already asked[^\n]*:\n- nothing yet$/)
})

test('model text in the log stays on one line', async () => {
  const d = deps([answer([call('pe\ner', { symbol: 'A\nB' }), call('return_between', { symbol: 'AAPL\n', from: '2026-11-01\r\n', to: '2026-12-01' })])])
  const r = await followUp(sheet(), loaded(), d)
  assert.deepEqual(r.calls.map((c) => c.outcome), ['refused', 'refused'])
  for (const c of r.calls) assert.doesNotMatch(c.name + c.args, /[\r\n]/)
  assert.equal(r.calls[0].name, 'pe er')
  assert.doesNotMatch(d.asked[1][1].content.split('Already asked')[1], /\n(?!- )/)
})

test('the news tool reports the 30-day gap for a past cut-off', async () => {
  const s = newSheet('risk', ['AAPL'], AS_OF - 60 * 86400, 'de')
  const r = await followUp(s, loaded(), deps([answer([call('news', { symbol: 'AAPL' })])]))
  assert.equal(r.calls[0].outcome, 'none')
  assert.equal(r.calls[0].reason, 'Nachrichten gibt es nur für die letzten 30 Tage')
})

test('a cut-off of today reports no news gap', async () => {
  const r = await followUp(sheet(), loaded(), deps([answer([call('news', { symbol: 'AAPL' })])]))
  assert.notEqual(r.calls[0].reason, 'Nachrichten gibt es nur für die letzten 30 Tage')
  assert.equal(r.calls[0].outcome, 'added')
})

test('the news tool reports the partial-news reason for a recent past cut-off', async () => {
  const s = newSheet('risk', ['AAPL'], AS_OF - 10 * 86400, 'de')
  const r = await followUp(s, loaded(), deps([answer([call('news', { symbol: 'AAPL' })])]))
  assert.equal(r.calls[0].outcome, 'none')
  assert.equal(r.calls[0].reason, 'Nachrichten nur teilweise (die Quelle reicht 30 Tage zurück)')
})

test('the news tool adds headlines before a recent past cut-off, the partial reason when there are none', async () => {
  const at = AS_OF - 10 * 86400
  const item = (n: number) => ({ time: at - n * 3600, headline: 'Old news ' + n, source: 'Reuters', url: 'https://example.com/' + n })
  const withNews = async () => ({ deals: [], filings: [], news: [item(1), item(2)], notes: [], fetchedAt: AS_OF, source: 'Finnhub' as const })
  const s = newSheet('risk', ['AAPL'], at, 'de')
  const r = await followUp(s, loaded(), deps([answer([call('news', { symbol: 'AAPL' })])], { events: withNews }))
  assert.equal(r.calls[0].outcome, 'added')
  assert.equal(s.notes.filter((n) => n.includes('Old news')).length, 2)
})

test('a malformed answer without calls ends the follow-up with a note, a plain end stays silent', async () => {
  const r = await followUp(sheet(), loaded(), deps([{ calls: [], text: '', stop: 'other', tokensIn: 10, tokensOut: 1 }]))
  assert.equal(r.stopped, 'Nachholen abgebrochen: Antwort des Modells nicht lesbar')
  const q = await followUp(sheet(), loaded(), deps([{ calls: [], text: 'DONE', stop: 'end', tokensIn: 10, tokensOut: 1 }]))
  assert.equal(q.stopped, undefined)
})

test('filing_section adds an excerpt, repeats and a full sheet end as repeat and limit', async () => {
  const s = sheet(['AAPL'], 'filing')
  s.reading = Array.from({ length: 4 }, (_, i) => ({ title: `x${i}`, text: 't', source: 's', date: 'd' }))
  const risks = [{ head: 'A', body: ' body one' }, { head: 'B', body: 'body two' }]
  const d = deps([answer([call('filing_section', { number: 1 }), call('filing_section', { number: 1 }), call('filing_section', { number: 2 })]), answer([])], { risks, report: { source: 'SEC (10-K vom 2026-02-01)', date: '2026-02-01' } })
  const r = await followUp(s, loaded(), d)
  assert.deepEqual(r.calls.map((c) => [c.args, c.outcome]), [['R1', 'added'], ['R1', 'repeat'], ['R2', 'limit']])
  assert.equal(s.reading.length, 5)
  assert.equal(s.reading[4].title, 'Risiko R1 (Text)')
  assert.equal(s.reading[4].text, 'A body one')
})
