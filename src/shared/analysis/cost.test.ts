import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setLang } from '../i18n.ts'
import type { NewAnalysis } from '../../main/analysisRun.ts'
import { providerById } from '../agents.ts'
import { costText, durationText, PRICES, startLine } from './cost.ts'

const run = (createdAt: number, tokens: { in: number; out: number }, model = 'claude-sonnet-5', durationSec = 60): NewAnalysis =>
  ({ method: 'risk', provider: 'anthropic', model, createdAt, tokens, durationSec }) as NewAnalysis

test('local models are free', () => {
  setLang('de')
  assert.equal(costText('ollama', 'llama3', [], 'risk'), 'Kostenlos, lokales Modell')
  assert.equal(costText('lmstudio', 'x', [], 'risk'), 'Kostenlos, lokales Modell')
  // Ollama passes these names on to its own servers.
  for (const model of ['gpt-oss:120b-cloud', 'glm-4.6:cloud']) assert.equal(costText('ollama', model, [], 'risk'), 'Kosten nicht bekannt')
  setLang('en')
  assert.equal(costText('ollama', 'llama3', [], 'risk'), 'Free, local model')
})

test('unknown model', () => {
  setLang('de')
  assert.equal(costText('openai', 'gpt-x', [run(1, { in: 1, out: 1 })], 'risk'), 'Kosten nicht bekannt')
  setLang('en')
  assert.equal(costText('openai', 'gpt-x', [], 'risk'), 'Cost not known')
})

test('no earlier run', () => {
  setLang('de')
  assert.equal(costText('anthropic', 'claude-sonnet-5', [], 'risk'), 'Kosten nicht bekannt (noch kein Lauf)')
  // Every Claude and Gemini model the app offers for the analysis has a price.
  for (const id of ['anthropic', 'google'] as const) for (const m of providerById(id).deep) assert.ok(PRICES[`${id}/${m}`], m)
  const other = [{ ...run(1, { in: 1, out: 1 }), method: 'compare' } as NewAnalysis, run(2, { in: NaN, out: 1 })]
  assert.equal(costText('anthropic', 'claude-sonnet-5', other, 'risk'), 'Kosten nicht bekannt (noch kein Lauf)')
  setLang('en')
  assert.equal(costText('anthropic', 'claude-sonnet-5', [], 'risk'), 'Cost not known (no run yet)')
})

test('estimate', () => {
  const past = [run(1, { in: 1e6, out: 0 }), run(2, { in: 1e6, out: 1e5 }), run(3, { in: 2e6, out: 2e5 })]
  // sonnet-5: in 2, out 10 -> 2, 3, 6 -> mean 3.67
  setLang('de')
  assert.equal(costText('anthropic', 'claude-sonnet-5', past, 'risk'), 'etwa 3,67 $ je Analyse')
  setLang('en')
  assert.equal(costText('anthropic', 'claude-sonnet-5', past, 'risk'), 'about $3.67 per analysis')
})

test('estimate for Gemini, from the tokens of a real run (AAPL, 24.12.)', () => {
  const neon = { ...run(1, { in: 68775, out: 67167 }, 'gemini-4-neon', 453), provider: 'google' } as NewAnalysis
  setLang('de')
  assert.equal(costText('google', 'gemini-4-neon', [neon], 'risk'), 'etwa 1,21 $ je Analyse')
})

test('estimate uses only the 5 newest runs', () => {
  const past = [run(1, { in: 1e9, out: 0 }), ...[2, 3, 4, 5, 6].map((i) => run(i, { in: 1e6, out: 0 }))]
  setLang('de')
  assert.equal(costText('anthropic', 'claude-sonnet-5', past, 'risk'), 'etwa 2,00 $ je Analyse')
})

test('duration: mean of the same runs as the cost, none without a run', () => {
  const t1 = { in: 1, out: 1 }
  setLang('de')
  assert.equal(durationText('anthropic', 'claude-sonnet-5', [], 'risk'), '')
  assert.equal(durationText('anthropic', 'claude-sonnet-5', [{ ...run(1, t1), method: 'compare' } as NewAnalysis], 'risk'), '')
  // The oldest of six runs drops out: mean of 40 and 50 s.
  const past = [run(1, t1, 'claude-sonnet-5', 9999), run(2, t1, 'claude-sonnet-5', 40), ...[3, 4, 5, 6].map((i) => run(i, t1, 'claude-sonnet-5', 50))]
  assert.equal(durationText('anthropic', 'claude-sonnet-5', past, 'risk'), 'dauert etwa 48 s')
  assert.equal(durationText('anthropic', 'claude-sonnet-5', [run(1, t1, 'claude-sonnet-5', 200)], 'risk'), 'dauert etwa 3 min')
  // Local and unpriced models know their duration too.
  assert.equal(durationText('ollama', 'llama3', [{ ...run(1, t1, 'llama3', 30), provider: 'ollama' } as NewAnalysis], 'risk'), 'dauert etwa 30 s')
  setLang('en')
  assert.equal(durationText('anthropic', 'claude-sonnet-5', past, 'risk'), 'takes about 48 s')
  assert.equal(durationText('anthropic', 'claude-sonnet-5', [run(1, t1, 'claude-sonnet-5', 200)], 'risk'), 'takes about 3 min')
})

test('startLine: model, cost and duration of the method', () => {
  setLang('de')
  assert.equal(startLine('anthropic', 'claude-sonnet-5', [run(1, { in: 1e6, out: 0 }, 'claude-sonnet-5', 30)], 'risk'), 'Modell: Claude Sonnet 5 über Claude (Anthropic) · etwa 2,00 $ je Analyse · dauert etwa 30 s')
  assert.equal(startLine('anthropic', 'claude-sonnet-5', [], 'risk'), 'Modell: Claude Sonnet 5 über Claude (Anthropic) · Kosten nicht bekannt (noch kein Lauf)')
})

test('rating: runs without a final report (before stage 2-5, two calls) do not count', () => {
  const rating = (createdAt: number, tokens: { in: number; out: number }, durationSec: number, full: boolean): NewAnalysis =>
    ({ ...run(createdAt, tokens, 'claude-sonnet-5', durationSec), method: 'rating', ...(full && { draftReport: 'Draft.' }) }) as NewAnalysis
  // sonnet-5: in 2, out 10. Old two-call runs cost 1 $, the newer three-call run 3 $.
  const old = [1, 2, 3, 4].map((i) => rating(i, { in: 5e5, out: 0 }, 60, false))
  const past = [...old, rating(5, { in: 1.5e6, out: 0 }, 180, true)]
  setLang('de')
  assert.equal(costText('anthropic', 'claude-sonnet-5', past, 'rating'), 'etwa 3,00 $ je Analyse')
  assert.equal(durationText('anthropic', 'claude-sonnet-5', past, 'rating'), 'dauert etwa 3 min')
  assert.equal(costText('anthropic', 'claude-sonnet-5', old, 'rating'), 'Kosten nicht bekannt (noch kein Lauf)')
  // A local model at 16k never writes the final report: its runs still give the duration.
  const local = old.map((a) => ({ ...a, provider: 'lmstudio', model: 'qwen' }) as NewAnalysis)
  assert.equal(durationText('lmstudio', 'qwen', local, 'rating'), 'dauert etwa 60 s')
})

test('runs taken over from a phone do not count', () => {
  setLang('en')
  const phone = { ...run(9, { in: 9e6, out: 9e6 }), gotAt: 10 }
  assert.equal(costText('anthropic', 'claude-sonnet-5', [phone], 'risk'), 'Cost not known (no run yet)')
  assert.equal(durationText('anthropic', 'claude-sonnet-5', [phone], 'risk'), '')
  const own = run(1, { in: 1e6, out: 0 })
  assert.equal(costText('anthropic', 'claude-sonnet-5', [phone, own], 'risk'), costText('anthropic', 'claude-sonnet-5', [own], 'risk'))
  // A review made here of such a run was paid here.
  assert.equal(costText('anthropic', 'claude-sonnet-5', [{ ...own, from: 'phone' }], 'risk'), costText('anthropic', 'claude-sonnet-5', [own], 'risk'))
})
