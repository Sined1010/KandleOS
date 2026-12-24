import test from 'node:test'
import assert from 'node:assert/strict'
import { aiLage } from '../shared/agents.ts'
import { t } from '../shared/i18n.ts'
import { OWN_RUNS, useOwnRunning } from './aiRoute.ts'
import { createPhoneKeys, keysNow, usePhoneKeys } from './phoneKeys.ts'

const KEY = 'sk-test-0123456789'
function setup(stored: Record<string, string> = {}) {
  const disk = new Map(Object.entries(stored))
  const keys = createPhoneKeys({
    secureGet: async ({ name }) => ({ value: disk.get(name) ?? null }),
    secureSet: async ({ name, value }) => void disk.set(name, value),
    secureRemove: async ({ name }) => void disk.delete(name)
  })
  return { disk, keys }
}
const version = () => usePhoneKeys.getState().version

test('has() gives booleans only, never a key', async () => {
  const { keys } = setup({ 'ai-openai': KEY, finnhub: 'x' })
  assert.deepEqual(await keys.has(), { anthropic: false, openai: true, google: false, deepseek: false, qwen: false })
})

test('set stores one provider and raises the version, which holds nothing else', async () => {
  const { disk, keys } = setup()
  const before = version()
  await keys.set('anthropic', KEY)
  assert.deepEqual([...disk], [['ai-anthropic', KEY]])
  assert.deepEqual(usePhoneKeys.getState(), { version: before + 1 })
})

test('set refuses spaces, line breaks and over 300 characters, and names no key in the error', async () => {
  const { disk, keys } = setup({ 'ai-anthropic': KEY })
  const before = version()
  for (const bad of ['', 'sk test', KEY + '\n', 'sk-\r\nX: y', 'sk-ü', 'x'.repeat(301)])
    await assert.rejects(keys.set('anthropic', bad), (e: Error) => /Ungültiger Schlüssel|Invalid key/.test(e.message) && (!bad || !e.message.includes(bad)))
  assert.equal(disk.get('ai-anthropic'), KEY)
  assert.equal(version(), before)
  await keys.set('anthropic', 'x'.repeat(300))
})

test('remove deletes ai-<provider> only and raises the version', async () => {
  const { disk, keys } = setup({ 'ai-anthropic': KEY, 'ai-openai': KEY, finnhub: 'x', link: 'y' })
  const before = version()
  await keys.remove('anthropic')
  assert.deepEqual([...disk.keys()], ['ai-openai', 'finnhub', 'link'])
  assert.equal(version(), before + 1)
  assert.equal((await keys.has()).anthropic, false)
})

test('a key deleted while the panel is open: no start at once, not only when the new answer is there', async () => {
  const { keys } = setup({ 'ai-anthropic': KEY })
  const lage = () => aiLage({ mobile: true, pc: 'none', route: 'own', hasKey: keysNow(shown, version())?.anthropic, running: false })
  let shown = { version: version(), keys: await keys.has() }
  assert.equal(lage(), 'ready')
  await keys.remove('anthropic')
  // The panel still holds the old answer.
  assert.equal(shown.keys.anthropic, true)
  assert.equal(lage(), 'checking')
  shown = { version: version(), keys: await keys.has() }
  assert.equal(lage(), 'ownNoKey')
})

test('while an own run is under way no key is changed or deleted: it reads the key for every paid request', async () => {
  const { disk, keys } = setup({ 'ai-anthropic': KEY })
  useOwnRunning.setState({ running: true })
  try {
    await assert.rejects(keys.set('anthropic', 'sk-new-0123456789'), { message: t(OWN_RUNS) })
    await assert.rejects(keys.remove('anthropic'), { message: t(OWN_RUNS) })
    assert.deepEqual([...disk], [['ai-anthropic', KEY]])
  } finally {
    useOwnRunning.setState({ running: false })
  }
  await keys.remove('anthropic')
  assert.equal(disk.size, 0)
})

test('a deletion the phone could not store is reported, not shown as done', async () => {
  const keys = createPhoneKeys({
    secureGet: async () => ({ value: null }),
    secureSet: async () => {},
    secureRemove: async () => ({ saved: false })
  })
  await assert.rejects(keys.remove('anthropic'), /gelöscht|deleted/)
})
