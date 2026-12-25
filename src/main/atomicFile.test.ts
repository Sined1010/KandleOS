import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readdir, readFile, rmdir, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readForImport, readOrSetAside, writeFileAtomic } from './atomicFile.ts'

test('writeFileAtomic replaces the file in one step and leaves no temp file behind', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kandleos-atomic-'))
  const file = join(dir, 'link-devices.bin')
  await writeFile(file, 'old')
  await writeFileAtomic(file, 'new', 0o600)
  assert.equal(await readFile(file, 'utf8'), 'new')
  assert.deepEqual(await readdir(dir), ['link-devices.bin'])
})

test('two writes of the same file at once both succeed and leave one of the two contents', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kandleos-atomic-'))
  const file = join(dir, 'x.bin')
  await Promise.all([writeFileAtomic(file, 'a'), writeFileAtomic(file, 'b')])
  assert.ok(['a', 'b'].includes(await readFile(file, 'utf8')))
  assert.deepEqual(await readdir(dir), ['x.bin'])
})

test('readOrSetAside returns a readable JSON file as it is', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kandleos-atomic-'))
  const file = join(dir, 'kandleos-store.json')
  await writeFile(file, '{"state":{}}')
  assert.equal(readOrSetAside(file, 5), '{"state":{}}')
})

test('readOrSetAside moves an empty or cut-off file aside, so the defaults cannot overwrite it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kandleos-atomic-'))
  const file = join(dir, 'kandleos-store.json')
  await writeFile(file, '')
  assert.equal(readOrSetAside(file, 5), null)
  assert.deepEqual(await readdir(dir), ['kandleos-store.broken-5.json'])
})

test('readOrSetAside without a file returns null and creates nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kandleos-atomic-'))
  assert.equal(readOrSetAside(join(dir, 'kandleos-store.json'), 5), null)
  assert.deepEqual(await readdir(dir), [])
})

test('a rename that the system refuses for a moment (file briefly locked) is tried again', { skip: process.platform !== 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kandleos-atomic-'))
  const file = join(dir, 'x.json')
  // A folder in the way makes Windows refuse the rename with EPERM, like a scanner holding the file.
  await mkdir(file)
  setTimeout(() => void rmdir(file), 60)
  await writeFileAtomic(file, 'new')
  assert.equal(await readFile(file, 'utf8'), 'new')
})

test('readOrSetAside does not take a file it cannot read for a missing one (locked, a folder): it throws', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kandleos-atomic-'))
  const file = join(dir, 'kandleos-store.json')
  await mkdir(file)
  assert.throws(() => readOrSetAside(file, 5))
})

test('readOrSetAside tries again when another program holds the file for a moment (virus scanner at start)', () => {
  let tries = 0
  const read = (): string => {
    if (++tries < 3) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    return '{"v":1}'
  }
  assert.equal(readOrSetAside('x.json', 5, read), '{"v":1}')
  assert.equal(tries, 3)
})

test('a write that fails leaves no temp file behind (backup next to the user file: unencrypted data)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kandleos-atomic-'))
  // A folder with something in it cannot be renamed over: the rename fails for good.
  const file = join(dir, 'Sicherung.json')
  await mkdir(join(file, 'inside'), { recursive: true })
  await assert.rejects(writeFileAtomic(file, 'data'))
  assert.deepEqual(await readdir(dir), ['Sicherung.json'])
})

test('an import does not take a store held by another program for a missing one, unless the app started without it', () => {
  const held = () => {
    throw Object.assign(new Error('held'), { code: 'EBUSY' })
  }
  assert.throws(() => readForImport('x.json', false, held), /held/)
  // Unreadable since the start: importing a backup is the way out.
  assert.equal(readForImport('x.json', true, held), null)
  // Readable again meanwhile: its settings and sync memory count.
  assert.equal(readForImport('x.json', true, () => '{"state":{}}'), '{"state":{}}')
})

test('a temp file left by a crash neither stops the next save nor gives it its rights; a link there is not followed', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kandleos-atomic-'))
  const file = join(dir, 'backup.json')
  await writeFile(file + '.tmp', 'half', { mode: 0o666 })
  await chmod(file + '.tmp', 0o666)
  await writeFileAtomic(file, 'new')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  const other = join(dir, 'other.txt')
  await writeFile(other, 'mine')
  await symlink(other, file + '.tmp')
  await writeFileAtomic(file, 'newer')
  assert.deepEqual([await readFile(other, 'utf8'), await readFile(file, 'utf8')], ['mine', 'newer'])
})
