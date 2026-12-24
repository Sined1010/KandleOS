import { app, safeStorage } from 'electron'
import { readFileSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AlpacaKeys } from '../data/alpaca'
import { writeFileAtomic } from './atomicFile'

// Keys live apart from the portable store file, encrypted for this OS user (DPAPI on Windows, Secret
// Service/KWallet on Linux). The window only learns whether Alpaca keys are set.
// Names are relative to userData (the TradingAgents keys use 'agents/…').
const file = (name: string): string => join(app.getPath('userData'), name)

export async function save(encrypted: string, plain: string, value: string): Promise<void> {
  // A file that cannot be decrypted now is kept aside, not overwritten or removed: it may hold keys a later start can
  // read again (an empty field in the settings may only mean the keyring is still locked).
  const bad = unreadable(encrypted, plain)
  // Held by another program right now: saving would lose what is in it. The user tries again.
  if (bad?.cause) throw bad.cause
  if (bad) await rename(file(encrypted), file(`${encrypted}.unreadable-${Date.now()}`)).catch(() => {})
  if (!value) {
    await rm(file(encrypted), { force: true })
    await rm(file(plain), { force: true })
    return
  }
  // The new file first, in one step; only then the other variant goes. A crash never leaves no file at all.
  if (safeStorage.isEncryptionAvailable()) {
    await writeFileAtomic(file(encrypted), safeStorage.encryptString(value))
    await rm(file(plain), { force: true })
  } else {
    // shortcut: without an OS keyring (some Linux setups) the key is plain text readable only by this user; install gnome-keyring/KWallet to get encryption.
    await writeFileAtomic(file(plain), value)
    await rm(file(encrypted), { force: true })
  }
}

/**
 * The encrypted file is there but cannot be decrypted: on Linux the keyring may still be locked right after login,
 * or the data folder came from another PC. Not the same as "no file", or the next save would wipe what is in it.
 * With a `cause` the file could not even be read (held by a virus scanner, say).
 */
export class Unreadable extends Error {}

function unreadable(encrypted: string, plain: string): Unreadable | null {
  try {
    read(encrypted, plain)
    return null
  } catch (e) {
    return e as Unreadable
  }
}

/** Null only when there is no such file. */
function onDisk(name: string): Buffer | null {
  try {
    return readFileSync(file(name))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Unreadable(name, { cause: e })
  }
}

export function read(encrypted: string, plain: string): string | null {
  const data = onDisk(encrypted)
  if (data) {
    try {
      return safeStorage.decryptString(data)
    } catch {
      throw new Unreadable(encrypted)
    }
  }
  return plain ? (onDisk(plain)?.toString('utf8') ?? null) : null
}

/** Keys are stored but cannot be read now (locked keyring, file in use): the getters below then say "none", which a backup must not believe. */
export const keysUnreadable = (): boolean =>
  [['finnhub-key.bin', 'finnhub-key.txt'], ['alpaca-key.bin', 'alpaca-key.json'], [join('agents', 'keys.bin'), join('agents', 'keys.json')]].some(([e, p]) => !!unreadable(e, p))

export function finnhubKey(): string {
  try {
    return read('finnhub-key.bin', 'finnhub-key.txt') ?? ''
  } catch {
    return ''
  }
}

/** Stores the key (empty removes it); the caller has checked it against FINNHUB_KEY_RE. */
export const saveFinnhubKey = (key: string): Promise<void> => save('finnhub-key.bin', 'finnhub-key.txt', key)

export function alpacaKeysFromDisk(): AlpacaKeys | null {
  try {
    return JSON.parse(read('alpaca-key.bin', 'alpaca-key.json') ?? 'null')
  } catch {
    return null
  }
}

export const saveAlpacaKeysToDisk = (k: AlpacaKeys | null): Promise<void> =>
  save('alpaca-key.bin', 'alpaca-key.json', k ? JSON.stringify(k) : '')
