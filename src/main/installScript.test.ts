import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
