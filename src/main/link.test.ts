import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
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
const phone = (id: string) => ({ id, name: id, key: 'k', lastCtr: 1, lastSeen: 1, ...(id === 'b' && { since: 5 }) })
await writeFile(file, JSON.stringify({ pcId: 'pc', enabled: false, vpnHost: '', autostart: false, devices: [phone('a'), phone('b')] }))
// Here for a start with a locked keyring: it cannot be decrypted.
const locked = join(dir, 'link-devices.bin')
await writeFile(locked, 'x')
const { isGone, isPaired, linkEnabled, linkStatus, readBody, removeDevice, setLinkEnabled, setVpnHost, startPairing } = await import('./link.ts')
const listed = () => linkStatus().devices.map((d) => d.id)
const onDisk = async () => JSON.parse(await readFile(file, 'utf8')).devices.map((d: { id: string }) => d.id)

test('no phone counts as removed while the list cannot be read', async () => {
  assert.deepEqual([isPaired('a'), isGone('a'), isGone('x')], [false, false, false])
  await rm(locked)
  assert.deepEqual([isPaired('a'), isGone('a'), isGone('x')], [true, false, true])
  // For b, paired after a was last heard of: b may be the same phone, unpaired there and paired again. Not the other way round.
  assert.deepEqual([isGone('a', 'b'), isGone('b', 'a')], [true, false])
})

test('keys held by another program are not "none", and nothing is saved over them', async () => {
  const { finnhubKey, keysUnreadable, read, save, Unreadable } = await import('./keys.ts')
  const held = join(dir, 'finnhub-key.bin')
  assert.equal(read('finnhub-key.bin', 'finnhub-key.txt'), null)
  // A folder where the file should be: reading fails with something other than "not found", like a locked file.
  await mkdir(held)
  assert.throws(() => read('finnhub-key.bin', 'finnhub-key.txt'), Unreadable)
  assert.deepEqual([keysUnreadable(), finnhubKey()], [true, ''])
  await assert.rejects(save('finnhub-key.bin', 'finnhub-key.txt', 'new'))
  assert.equal((await stat(held)).isDirectory(), true)
  await rm(held, { recursive: true })
  // The same for the plain file (no keyring).
  const plain = join(dir, 'finnhub-key.txt')
  await mkdir(plain)
  assert.equal(keysUnreadable(), true)
  await assert.rejects(save('finnhub-key.bin', 'finnhub-key.txt', ''))
  assert.equal((await stat(plain)).isDirectory(), true)
  await rm(plain, { recursive: true })
  await save('finnhub-key.bin', 'finnhub-key.txt', 'new')
  assert.deepEqual([keysUnreadable(), finnhubKey()], [false, 'new'])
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

test('a body in thousands of tiny pieces is cut off like one too big: each piece costs memory of its own', () => {
  const send = (n: number, piece: Buffer) => {
    let cut = false
    let got: number | null = null
    const req = Object.assign(new EventEmitter(), { socket: { destroy: () => void (cut = true) } })
    readBody(req as unknown as Parameters<typeof readBody>[0], (raw) => (got = raw.length))
    for (let i = 0; i < n && !cut; i++) req.emit('data', piece)
    if (!cut) req.emit('end')
    return [cut, got]
  }
  assert.deepEqual(send(25_000, Buffer.from('x')), [true, null])
  assert.deepEqual(send(9, Buffer.alloc(1024 * 1024)), [true, null])
  // A big sync in usual network pieces.
  assert.deepEqual(send(5_000, Buffer.alloc(1_400)), [false, 7_000_000])
})

test('phone access switched off is off even when that cannot be saved; switched on without saving it stays off', async (t) => {
  t.mock.method(console, 'error', () => {})
  await setLinkEnabled(true)
  // An open server would keep the tests from ending.
  t.after(() => setLinkEnabled(false).catch(() => {}))
  // Whether the server runs; not at first where another KandleOS holds the port.
  const open = () => { try { startPairing(); return true } catch (e) { return !/ist aus|is off/.test((e as Error).message) } }
  assert.ok(open() || linkStatus().error)
  await mkdir(`${file}.tmp`)
  await assert.rejects(setLinkEnabled(false), /Neustart|restart/)
  assert.deepEqual([linkEnabled(), open()], [false, false])
  await assert.rejects(setLinkEnabled(true))
  assert.deepEqual([linkEnabled(), open()], [false, false])
  await rm(`${file}.tmp`, { recursive: true })
  await setLinkEnabled(false)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).enabled, false)
})
