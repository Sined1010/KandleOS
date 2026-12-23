import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { NewAnalysis } from '../../../main/analysisRun.ts'
import { aiRunSign, beginAiRun, endAiRun, stepAiRun, useAiRun } from './aiRun.ts'

const result = { id: 'r1' } as NewAnalysis

const sign = (symbol = 'AAPL', replayTime?: number) => aiRunSign(useAiRun.getState(), symbol, replayTime)

test('the sign follows a run and names another symbol than the chart\'s', () => {
  assert.equal(sign(), null)
  beginAiRun('AAPL')
  assert.deepEqual(sign(), { kind: 'running', other: '' })
  assert.deepEqual(sign('MSFT'), { kind: 'running', other: 'AAPL' })
  // The end is told twice: the null first, then the result. No gap in between.
  stepAiRun('write')
  stepAiRun(null)
  assert.equal(sign()?.kind, 'running')
  endAiRun(result)
  assert.deepEqual(sign('MSFT'), { kind: 'done', other: 'AAPL' })
  assert.equal(useAiRun.getState().ended?.result, result)
  beginAiRun('MSFT')
  assert.equal(useAiRun.getState().ended, null)
  endAiRun('HTTP 500')
  assert.deepEqual(sign('MSFT'), { kind: 'failed', other: '' })
})

test('a cancelled run leaves no sign, one that finished anyway does', () => {
  beginAiRun('AAPL')
  useAiRun.setState({ cancelled: true })
  endAiRun('Analyse abgebrochen')
  assert.equal(sign(), null)
  assert.equal(useAiRun.getState().ended?.error, 'Analyse abgebrochen') // the panel still says so
  beginAiRun('AAPL')
  useAiRun.setState({ cancelled: true })
  endAiRun(result)
  assert.equal(sign()?.kind, 'done')
})

test('"Abbrechen" that did not reach the PC is no cancel: the sign says so while the panel is closed', () => {
  beginAiRun('AAPL')
  useAiRun.setState({ cancelled: true })
  endAiRun('PC nicht erreichbar', true)
  assert.deepEqual(sign(), { kind: 'failed', other: '' })
  assert.equal(useAiRun.getState().ended?.error, 'PC nicht erreichbar')
})

test('a run not started here ends with its null and never takes the name of a refused own one', () => {
  beginAiRun('MSFT')
  endAiRun('Es läuft bereits eine Analyse')
  useAiRun.setState({ ended: null })
  stepAiRun('write')
  assert.deepEqual(sign('AAPL'), { kind: 'running', other: '' })
  stepAiRun(null)
  assert.equal(sign('AAPL'), null)
})

test('in replay no sign for another symbol: opening it would end the replay', () => {
  beginAiRun('AAPL')
  assert.equal(sign('MSFT', 100), null)
  assert.equal(sign('AAPL', 100)?.kind, 'running')
})

test('a result the replay must not show has no sign until it may', () => {
  beginAiRun('AAPL')
  endAiRun(result)
  assert.equal(sign('AAPL', 100), null, 'a live run')
  assert.equal(sign()?.kind, 'done')
  beginAiRun('AAPL')
  endAiRun({ id: 'r2', replay: true, asOf: 100 } as NewAnalysis)
  assert.equal(sign('AAPL', 99), null, 'stepped back before it')
  assert.equal(sign('AAPL', 100)?.kind, 'done')
  assert.equal(sign('MSFT')?.kind, 'done', 'after the replay')
})
