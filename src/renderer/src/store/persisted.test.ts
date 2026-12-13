import test from 'node:test'
import assert from 'node:assert/strict'
import { checkPhoneAi, PERSISTED, persistedOnly } from './persisted.ts'

test('only the saved fields come back from a file; memory-only state never does (audit run-2, 08.12.)', () => {
  // replay/history/journalOpen are session state: a backup carrying them drove bookings or broke every start.
  const p = persistedOnly({ symbol: 'AAPL', replay: null, history: null, journalOpen: true, replayPick: true, setSymbol: 1 })
  assert.deepEqual(p, { symbol: 'AAPL' })
  for (const k of ['replay', 'history', 'journalOpen', 'replayPick', 'finnhubKey']) assert.ok(!(PERSISTED as readonly string[]).includes(k), k)
  assert.deepEqual(persistedOnly(undefined), {})
})

test('phoneAi is saved, and only a cloud provider with a clean model comes back from a file', () => {
  assert.ok((PERSISTED as readonly string[]).includes('phoneAi'))
  assert.deepEqual(checkPhoneAi({ provider: 'anthropic', model: 'claude-sonnet-5' }), { provider: 'anthropic', model: 'claude-sonnet-5' })
  for (const bad of [{ provider: 'ollama', model: 'qwen3:latest' }, { provider: 'anthropic', model: 'claude sonnet' }, 42, null, undefined, [], { provider: 'anthropic' }])
    assert.equal(checkPhoneAi(bad), null, JSON.stringify(bad))
  // Extra fields from a foreign file are dropped.
  assert.deepEqual(checkPhoneAi({ provider: 'openai', model: 'gpt-6-sol', key: 'x' }), { provider: 'openai', model: 'gpt-6-sol' })
})
