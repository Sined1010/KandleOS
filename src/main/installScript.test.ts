import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// The Linux updater trusts only this key (08.12. audit): a key changed in SECURITY.md alone would stop every update.
test('install.sh checks the release signature with the key SECURITY.md publishes, before it downloads the archive', () => {
  const sh = readFileSync('linux/install.sh', 'utf8')
  const key = /kandleos-release (ssh-ed25519 [A-Za-z0-9+/=]+)/.exec(sh)?.[1]
  assert.ok(key, 'pinned key in install.sh')
  assert.ok(readFileSync('SECURITY.md', 'utf8').includes(key), 'same key in SECURITY.md')
  const verify = sh.indexOf('ssh-keygen -Y verify')
  assert.ok(verify > 0 && verify < sh.indexOf('"$RELEASE/$NAME"'), 'signature checked before the archive is fetched')
})

test('install.sh --uninstall also removes the start-at-login entry, and leaves the data', { skip: process.platform === 'win32' }, () => {
  const home = mkdtempSync(join(tmpdir(), 'kandleos-'))
  try {
    const at = (p: string) => join(home, '.config', p)
    mkdirSync(at('autostart'), { recursive: true })
    mkdirSync(at('kandleos'))
    writeFileSync(at('autostart/kandleos.desktop'), '')
    writeFileSync(at('autostart/other.desktop'), '')
    // Only HOME and PATH: an XDG folder of this machine must never be touched.
    execFileSync('bash', ['linux/install.sh', '--uninstall'], { env: { HOME: home, PATH: process.env.PATH } })
    assert.deepEqual(readdirSync(at('autostart')), ['other.desktop'])
    assert.ok(existsSync(at('kandleos')))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('install.sh run again from the installed folder keeps the app, also when the home lies behind a link', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'kandleos-'))
  try {
    const archive = join(root, 'archive')
    mkdirSync(archive)
    copyFileSync('linux/install.sh', join(archive, 'install.sh'))
    for (const f of ['kandleos', 'chrome_crashpad_handler', 'chrome-sandbox', 'icon.svg']) writeFileSync(join(archive, f), 'x')
    mkdirSync(join(root, 'real'))
    symlinkSync('real', join(root, 'home'))
    const HOME = join(root, 'home')
    const app = join(HOME, '.local/share/kandleos-app')
    // No terminal: it asks nothing and leaves the sandbox helper as it is.
    const run = (script: string) => execFileSync('bash', [script], { env: { HOME, PATH: process.env.PATH }, stdio: ['ignore', 'ignore', 'pipe'] })
    run(join(archive, 'install.sh'))
    const files = readdirSync(app).sort()
    assert.equal(files.length, 5)
    // The script itself advises this, to set up the sandbox later.
    run(join(app, 'install.sh'))
    assert.deepEqual(readdirSync(app).sort(), files)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('install.sh does not replace an app that is running', { skip: process.platform !== 'linux' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'kandleos-'))
  const archive = join(root, 'archive')
  const app = join(root, '.local/share/kandleos-app')
  mkdirSync(archive)
  mkdirSync(app, { recursive: true })
  copyFileSync('linux/install.sh', join(archive, 'install.sh'))
  for (const f of ['kandleos', 'chrome_crashpad_handler', 'chrome-sandbox', 'icon.svg']) writeFileSync(join(archive, f), 'new')
  // Node under the app's name. Not /bin/sleep: since Ubuntu 26.04 it goes by its own name and ends at once under another.
  symlinkSync(process.execPath, join(app, 'kandleos'))
  const running = spawn(join(app, 'kandleos'), ['-e', 'setTimeout(() => {}, 60_000)'])
  try {
    await once(running, 'spawn')
    const install = () => spawnSync('bash', [join(archive, 'install.sh')], { env: { HOME: root, PATH: process.env.PATH }, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' })
    const refused = install()
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /beenden/)
    assert.deepEqual(readdirSync(app), ['kandleos'])
    running.kill()
    await once(running, 'exit')
    assert.equal(install().status, 0)
    assert.equal(readFileSync(join(app, 'kandleos'), 'utf8'), 'new')
  } finally {
    running.kill()
    rmSync(root, { recursive: true, force: true })
  }
})

test('install.sh gives up the sandbox only where the system allows Electron none without the helper', { skip: process.platform === 'win32' }, () => {
  const restricted = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns'
  // Ubuntu lets unshare through but not Electron.
  const blocked = existsSync(restricted) && readFileSync(restricted, 'utf8').trim() !== '0'
  for (const allowed of [true, false]) {
    const root = mkdtempSync(join(tmpdir(), 'kandleos-'))
    try {
      const archive = join(root, 'archive')
      mkdirSync(archive)
      copyFileSync('linux/install.sh', join(archive, 'install.sh'))
      for (const f of ['kandleos', 'chrome_crashpad_handler', 'chrome-sandbox', 'icon.svg']) writeFileSync(join(archive, f), 'x')
      mkdirSync(join(root, 'bin'))
      writeFileSync(join(root, 'bin/unshare'), `#!/bin/sh\nexit ${allowed ? 0 : 1}\n`, { mode: 0o755 })
      const HOME = join(root, 'home')
      // Start at login was switched on while there was no sandbox.
      const login = join(HOME, '.config/autostart/kandleos.desktop')
      mkdirSync(dirname(login), { recursive: true })
      writeFileSync(login, 'Exec="/x/kandleos" --hidden --no-sandbox\n')
      execFileSync('bash', [join(archive, 'install.sh')], { env: { HOME, PATH: `${join(root, 'bin')}:${process.env.PATH}` }, stdio: ['ignore', 'ignore', 'pipe'] })
      const entry = readFileSync(join(HOME, '.local/share/applications/kandleos.desktop'), 'utf8')
      assert.equal(/^Exec=.*--no-sandbox/m.test(entry), !allowed || blocked)
      assert.equal(readFileSync(login, 'utf8'), `Exec="/x/kandleos" --hidden${!allowed || blocked ? ' --no-sandbox' : ''}\n`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})
