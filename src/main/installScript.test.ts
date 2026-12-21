import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
