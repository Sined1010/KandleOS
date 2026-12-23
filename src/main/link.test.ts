import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'kandleos-link-'))
const ELECTRON = `export const app = { getPath: () => ${JSON.stringify(dir)}, on: () => {}, getVersion: () => '1' }; export const safeStorage = { isEncryptionAvailable: () => false }`
// The imports of main leave out ".ts", which only the bundler resolves.
registerHooks({
  resolve: (name, context, next) =>
    name === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(ELECTRON)}`, shortCircuit: true } : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const file = join(dir, 'link-devices.json')
const phone = (id: string) => ({ id, name: id, key: 'k', lastCtr: 1, lastSeen: 1 })
await writeFile(file, JSON.stringify({ pcId: 'pc', enabled: false, vpnHost: '', autostart: false, devices: [phone('a'), phone('b')] }))
// Here for a start with a locked keyring: it cannot be decrypted.
const locked = join(dir, 'link-devices.bin')
await writeFile(locked, 'x')
const { isGone, isPaired, linkStatus, removeDevice, setVpnHost } = await import('./link.ts')
const listed = () => linkStatus().devices.map((d) => d.id)
const onDisk = async () => JSON.parse(await readFile(file, 'utf8')).devices.map((d: { id: string }) => d.id)

test('no phone counts as removed while the list cannot be read', async () => {
  assert.deepEqual([isPaired('a'), isGone('a'), isGone('x')], [false, false, false])
  await rm(locked)
  assert.deepEqual([isPaired('a'), isGone('a'), isGone('x')], [true, false, true])
})

test('a phone whose removal cannot be saved is locked out, stays in the list and goes with the next try', async (t) => {
  t.mock.method(console, 'error', () => {})
  // The file cannot be written.
  await mkdir(`${file}.tmp`)
  for (let n = 0; n < 2; n++) {
    await assert.rejects(removeDevice('a'), /remove it once more/)
    assert.deepEqual([isPaired('a'), isPaired('b'), listed().sort(), await onDisk()], [false, true, ['a', 'b'], ['a', 'b']])
  }
  await rm(`${file}.tmp`, { recursive: true })
  assert.deepEqual((await removeDevice('a')).devices.map((d) => d.id), ['b'])
  assert.deepEqual([listed(), await onDisk()], [['b'], ['b']])
  // Whatever is saved next takes it along too.
  await mkdir(`${file}.tmp`)
  await assert.rejects(removeDevice('b'))
  await rm(`${file}.tmp`, { recursive: true })
  await setVpnHost('')
  assert.deepEqual([listed(), await onDisk()], [[], []])
})
