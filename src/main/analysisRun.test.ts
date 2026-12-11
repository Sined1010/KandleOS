import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang } from '../shared/i18n.ts'
import { checkRunRequest, runAnalysis, type RunDeps, type Step } from './analysisRun.ts'
import type { Daily } from '../shared/analysis/asof.ts'
import type { ChatRequest, ChatResult } from './llm.ts'

const NOW = Date.UTC(2026, 11, 10, 12) // ms
const START = NOW / 1000 - 301 * 86400
const daily = (symbol: string): Daily => ({
  symbol,
  candles: Array.from({ length: 300 }, (_, i) => {
    const close = 100 + 10 * Math.sin(i / 7) + i * 0.1
    return { time: Math.floor(START / 86400) * 86400 + i * 86400, open: close, high: close + 1, low: close - 1, close, volume: 10 }
  }),
  currency: 'USDT',
  source: 'Binance'
})

function deps(over: Partial<RunDeps> = {}, answer = 'Der Kurs [1] ist da.'): RunDeps & { steps: Step[]; asked: ChatRequest[] } {
  const steps: Step[] = []
  const asked: ChatRequest[] = []
  return {
    steps,
    asked,
    daily: async (symbol) => daily(symbol),
    events: async () => ({ deals: [], filings: [], news: [], notes: [], fetchedAt: 0 }),
    riskFree: async () => ({ what: 'rate', reason: 'no key' }),
    chat: async (r): Promise<ChatResult> => {
      asked.push(r)
      return { text: answer, stop: 'end', tokensIn: 10, tokensOut: 20 }
    },
    now: () => NOW,
    // The fact texts follow the app's language, so the check must read the same one.
    lang: () => getLang(),
    onStep: (s) => steps.push(s),
    cancelled: () => false,
    appVersion: '1.1.0',
    ...over
  }
}
const req = { method: 'technical', symbols: ['ETHUSDT'], provider: 'lmstudio', model: 'qwen/qwen3-30b-a3b' }

test('checkRunRequest refuses wrong counts, duplicates and odd fields', () => {
  assert.throws(() => checkRunRequest({ ...req, method: 'compare' }))
  assert.throws(() => checkRunRequest({ ...req, method: 'compare', symbols: ['ETHUSDT', 'ETHUSDT'] }))
  assert.throws(() => checkRunRequest({ ...req, symbols: ['ETHUSDT', 'BTCUSDT'] }))
  assert.throws(() => checkRunRequest({ ...req, provider: 'tauric' }))
  assert.throws(() => checkRunRequest({ ...req, serverUrl: 'file:///etc' }))
  assert.throws(() => checkRunRequest({ ...req, symbols: ['eth usdt'] }))
  assert.deepEqual(checkRunRequest({ ...req, method: 'compare', symbols: ['ETHUSDT', 'BTCUSDT'], extra: 1 }).symbols, ['ETHUSDT', 'BTCUSDT'])
})

test('a full run checks the figures and adds the sources', async () => {
  const d = deps()
  const close = (await runAnalysis(req, deps())).sheet.facts[0]
  const answer = `Schlusskurs ${close.text} [1], RSI 14 bei 999 [2].`
  const r = await runAnalysis(req, deps({}, answer))
  assert.deepEqual(r.check, { untagged: 0, mismatched: 1 })
  assert.match(r.report, /≠/)
  assert.match(r.report, /### (Quellen|Sources)/)
  assert.equal(r.format, 1)
  assert.match(r.id, /^2026-12-10_\d+$/)
  await runAnalysis(req, d)
  assert.deepEqual(d.steps, ['data', 'compute', 'write', 'check'])
  assert.equal(d.asked[0].maxTokens, 16000)
  assert.equal(d.asked[0].provider, 'lmstudio')
})

test('a cut-off answer gets a note', async () => {
  const d = deps({ chat: async () => ({ text: 'Text', stop: 'length', tokensIn: 1, tokensOut: 1 }) })
  assert.match((await runAnalysis(req, d)).report, /abgeschnitten|cut off/)
})

test('cancel between steps stops before the model is asked', async () => {
  let n = 0
  const d = deps({ cancelled: () => n++ > 0 })
  await assert.rejects(runAnalysis(req, d), /abgebrochen|canceled/)
  assert.equal(d.asked.length, 0)
})

test('a model error passes through', async () => {
  const d = deps({ chat: async () => { throw new Error('LM Studio HTTP 500') } })
  await assert.rejects(runAnalysis(req, d), /LM Studio HTTP 500/)
})

test('risk asks the index too, compare asks every value', async () => {
  const asked: string[] = []
  const d = deps({ daily: async (s) => (asked.push(s), daily(s)) })
  await runAnalysis({ ...req, method: 'risk' }, d)
  assert.deepEqual(asked, ['ETHUSDT', 'BTCUSDT'])
  asked.length = 0
  await runAnalysis({ ...req, method: 'compare', symbols: ['ETHUSDT', 'SOLUSDT'] }, d)
  assert.deepEqual(asked.sort(), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'])
})

test('no prices at all is an error, not an empty report', async () => {
  const d = deps({ daily: async (s) => ({ what: `Prices ${s}`, reason: 'off' }) })
  await assert.rejects(runAnalysis(req, d), /off/)
  assert.equal(d.asked.length, 0)
})

test('technical fetches no index, crypto risk asks no events, stock risk does', async () => {
  const asked: string[] = []
  let events = 0
  const d = deps({ daily: async (s) => (asked.push(s), daily(s)), events: async () => (events++, { deals: [], filings: [], news: [], notes: [], fetchedAt: 0 }) })
  await runAnalysis(req, d)
  assert.deepEqual(asked, ['ETHUSDT'])
  await runAnalysis({ ...req, method: 'risk' }, d)
  assert.equal(events, 0)
  await runAnalysis({ ...req, method: 'risk', symbols: ['AAPL'] }, d)
  assert.equal(events, 1)
})
