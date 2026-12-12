import test from 'node:test'
import assert from 'node:assert/strict'
import { createJobs } from './analysisJob.ts'
import type { NewAnalysis, RunRequest } from './analysisRun.ts'

const req = { method: 'technical', symbols: ['AAPL'], provider: 'anthropic', model: 'm' } as RunRequest
const done = (id: string, folderId?: string) => ({ a: { id, ...(folderId && { folderId }) } as unknown as NewAnalysis })

test('begin shows the running job, step updates it, end clears it and keeps the end', () => {
  let t = 1000
  const j = createJobs(() => t++)
  const started = j.begin(req, 'pc')
  assert.equal(started, 1000)
  j.step('fetch')
  const v = j.view()
  assert.deepEqual(v.running, { started, method: 'technical', symbols: ['AAPL'], step: 'fetch', by: 'pc' })
  assert.equal(v.last, null)
  j.end(started, done('2026-01-01_1', 'f'))
  const w = j.view(started)
  assert.equal(w.running, null)
  assert.deepEqual(w.last, { started, symbol: 'AAPL', by: 'pc', id: '2026-01-01_1', folderId: 'f' })
})

test('view(started) finds its own end, view() the newest; an error end has error and no id', () => {
  let t = 1
  const j = createJobs(() => t++)
  const a = j.begin(req, 'phone-1')
  j.end(a, done('x_1'))
  const b = j.begin(req, 'pc')
  j.end(b, { error: 'boom' })
  assert.equal(j.view(a).last?.id, 'x_1')
  assert.equal(j.view().last?.started, b)
  assert.equal(j.view(b).last?.error, 'boom')
  assert.equal('id' in j.view(b).last!, false)
  assert.equal(j.view(12345).last, null)
})

test('only the last 10 ends are kept', () => {
  let t = 1
  const j = createJobs(() => t++)
  const first = j.begin(req, 'pc')
  j.end(first, done('a_1'))
  for (let i = 0; i < 10; i++) j.end(j.begin(req, 'pc'), done('a_1'))
  assert.equal(j.view(first).last, null)
})

test('a late step or end of an older run does not touch the running one', () => {
  let t = 1
  const j = createJobs(() => t++)
  const a = j.begin(req, 'pc')
  j.end(a, done('a_1'))
  const b = j.begin(req, 'pc')
  j.end(a, { error: 'late' })
  assert.equal(j.view().running?.started, b)
})

test('an end without error text still reads as an error', () => {
  const j = createJobs(() => 1)
  const s = j.begin(req, 'pc')
  j.end(s, { error: '' })
  assert.equal(j.view(s).last?.error, 'Analysis canceled')
})
