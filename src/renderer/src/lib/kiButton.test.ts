import test from 'node:test'
import assert from 'node:assert/strict'
import { PERSISTED } from '../store/persisted.ts'
import { aiModeOf, kiButton } from './kiButton.ts'

test('set to the analysis, the button always opens it and never touches the forecast', () => {
  for (const state of ['idle', 'loading', 'shown', 'error'] as const)
    for (const tooFew of [false, true]) assert.deepEqual(kiButton('analysis', state, tooFew), { tap: 'analysis', shown: false, loading: false })
})

test('set to the forecast, it starts, waits or switches off', () => {
  assert.deepEqual(kiButton('forecast', 'idle', false), { tap: 'start', shown: false, loading: false })
  assert.deepEqual(kiButton('forecast', 'error', false), { tap: 'start', shown: false, loading: false })
  assert.deepEqual(kiButton('forecast', 'loading', false), { tap: null, shown: false, loading: true })
  assert.deepEqual(kiButton('forecast', 'shown', false), { tap: 'off', shown: true, loading: false })
  assert.equal(kiButton('forecast', 'idle', true).tap, null)
  // A phone that was never paired: the menu, also with too few candles; what is set to the analysis or shows a forecast stays as it is.
  for (const state of ['idle', 'loading', 'error'] as const) for (const tooFew of [false, true]) assert.equal(kiButton('forecast', state, tooFew, true).tap, 'menu')
  assert.equal(kiButton('forecast', 'shown', false, true).tap, 'off')
  assert.equal(kiButton('analysis', 'idle', false, true).tap, 'analysis')
})

test('the choice is saved, and anything unknown from a file means forecast', () => {
  assert.ok((PERSISTED as readonly string[]).includes('aiMode'))
  assert.equal(aiModeOf('analysis'), 'analysis')
  for (const bad of ['forecast', undefined, null, 1, {}, 'x']) assert.equal(aiModeOf(bad), 'forecast')
})
