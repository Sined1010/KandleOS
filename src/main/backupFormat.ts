// The API keys of a backup file, sealed with a password (PC only). The file itself is shared/backup.ts.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { keyEnvFor, PROVIDERS } from '../shared/agents.ts'
import { KDF, type SealedKeys } from '../shared/backup.ts'
import { t } from '../shared/i18n.ts'
import { ALPACA_KEY_RE, FINNHUB_KEY_RE, isObj, MIN_PASSWORD } from '../shared/types.ts'

export interface BackupKeys {
  finnhub?: string
  alpaca?: { id: string; secret: string }
  /** Provider and FRED keys of the comprehensive analysis, by key name (shared/agents.ts). */
  agents?: Record<string, string>
}

/** What the user calls the keys in a backup, for the message after the export. */
export const keyNames = (k: BackupKeys): string[] => [
  ...(k.finnhub ? ['Finnhub'] : []),
  ...(k.alpaca ? ['Alpaca'] : []),
  ...Object.keys(k.agents ?? {}).map((name) => (name === 'fred' ? 'FRED' : t(PROVIDERS.find((p) => p.id === name)?.label ?? name)))
]

const derive = (password: string, salt: Buffer): Buffer =>
  scryptSync(password.normalize('NFC'), salt, 32, { N: KDF.n, r: KDF.r, p: KDF.p, maxmem: 64 * 1024 * 1024 })

export { MIN_PASSWORD }

export function sealKeys(keys: BackupKeys, password: string): SealedKeys {
  if (password.length < MIN_PASSWORD) throw new Error(t('Das Passwort muss mindestens {n} Zeichen haben.', { n: String(MIN_PASSWORD) }))
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', derive(password, salt), iv)
  const data = Buffer.concat([cipher.update(JSON.stringify(keys), 'utf8'), cipher.final()])
  const b64 = (b: Buffer) => b.toString('base64')
  return { kdf: 'scrypt', ...KDF, salt: b64(salt), iv: b64(iv), tag: b64(cipher.getAuthTag()), data: b64(data) }
}

/** Decrypts and checks the keys; throws on a wrong password or invalid content. */
export function openKeys(sealed: SealedKeys, password: string): BackupKeys {
  let plain: string
  try {
    const decipher = createDecipheriv('aes-256-gcm', derive(password, Buffer.from(sealed.salt, 'base64')), Buffer.from(sealed.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'))
    plain = Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8')
  } catch {
    throw new Error(t('Falsches Passwort'))
  }
  return checkKeys(JSON.parse(plain))
}

const fail = (): never => {
  throw new Error(t('Keine gültige KandleOS-Sicherung'))
}

/** Same rules as entering the keys by hand (index.ts, alpaca.ts, agents.ts). */
export function checkKeys(v: unknown): BackupKeys {
  if (!isObj(v)) return fail()
  const out: BackupKeys = {}
  if (v.finnhub !== undefined) {
    if (typeof v.finnhub !== 'string' || !v.finnhub || !FINNHUB_KEY_RE.test(v.finnhub)) return fail()
    out.finnhub = v.finnhub
  }
  if (v.alpaca !== undefined) {
    const a = v.alpaca
    if (!isObj(a) || typeof a.id !== 'string' || typeof a.secret !== 'string') return fail()
    if (!ALPACA_KEY_RE.test(a.id) || !ALPACA_KEY_RE.test(a.secret)) return fail()
    out.alpaca = { id: a.id, secret: a.secret }
  }
  if (v.agents !== undefined) {
    if (!isObj(v.agents)) return fail()
    out.agents = {}
    for (const [name, value] of Object.entries(v.agents)) {
      if (!keyEnvFor(name) || typeof value !== 'string' || !/^[\x21-\x7e]{1,300}$/.test(value)) return fail()
      out.agents[name] = value
    }
  }
  return out
}

