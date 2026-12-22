import test from 'node:test'
import assert from 'node:assert/strict'
import { parseBackup } from '../shared/backup.ts'
import { checkKeys, keyNames, openKeys, sealKeys } from './backupFormat.ts'

const keys = { finnhub: 'abc123', alpaca: { id: 'AKID1234567890', secret: 'SECRET1234567890' }, agents: { anthropic: 'sk-ant-x', fred: 'f1' } }
const backup = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ app: 'KandleOS', format: 1, appVersion: '0.1.0', exportedAt: '2026-10-23T10:00:00.000Z', store: null, analyses: [], keys: null, ...over })

test('keys survive sealing only with the right password', () => {
  const sealed = sealKeys(keys, 'richtig-langes-passwort')
  assert.ok(!JSON.stringify(sealed).includes('SECRET1234567890'))
  assert.deepEqual(openKeys(sealed, 'richtig-langes-passwort'), keys)
  assert.throws(() => openKeys(sealed, 'falsches-passwort'))
  assert.throws(() => sealKeys(keys, 'kurz'))
})

test('key checks follow the rules for entering keys by hand', () => {
  assert.deepEqual(checkKeys({}), {})
  for (const bad of [{ finnhub: 'a b' }, { finnhub: '' }, { alpaca: { id: 'short', secret: 'SECRET1234567890' } }, { agents: { constructor: 'x' } }, { agents: { evil: 'x' } }, { agents: { fred: 'has space' } }, [], null])
    assert.throws(() => checkKeys(bad), JSON.stringify(bad))
})

test('imported key blobs cannot choose expensive key-derivation settings', () => {
  const sealed = sealKeys(keys, 'richtig-langes-passwort')
  assert.equal(parseBackup(backup({ keys: sealed })).keys?.data, sealed.data)
  assert.throws(() => parseBackup(backup({ keys: { ...sealed, n: 2 ** 30 } })))
})

test('keyNames tells which keys a backup holds, never the keys', () => {
  assert.deepEqual(keyNames({ finnhub: 'f', alpaca: { id: 'i', secret: 's' }, agents: { anthropic: 'a', fred: 'r' } }), ['Finnhub', 'Alpaca', 'Claude (Anthropic)', 'FRED'])
  assert.deepEqual(keyNames({}), [])
})
