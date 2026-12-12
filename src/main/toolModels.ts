// "Can this model use tools?": a fixed answer for cloud providers, a remembered probe for local models.
// No electron import, so the tests can point it at a temporary folder.
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ProviderId } from '../shared/agents.ts'
import { t } from '../shared/i18n.ts'
import { writeFileAtomic } from './atomicFile.ts'
import { TOOL_PROVIDERS, type ChatMessage, type ToolSpec, type ToolStep } from './llm.ts'

export type ToolsAnswer = { ok: true } | { ok: false; reason: string }

export const PROBE_TOOL: ToolSpec = { name: 'ping', description: 'Answers with pong.', parameters: { type: 'object', properties: {} } }
export const probeMessages: ChatMessage[] = [{ role: 'user', content: 'Please call the tool ping now.' }]
export const PROBE = { maxTokens: 2000, timeoutMs: 120_000 }

const NO_DAYS = 30
type Saved = Record<string, { ok: boolean; at: number }>

export function createToolModels(
  file: string,
  probe: (provider: ProviderId, model: string, serverUrl?: string) => Promise<ToolStep>,
  now: () => number = Date.now
) {
  const no = (): ToolsAnswer => ({ ok: false, reason: t('Nachholen: Modell kann keine Werkzeuge') })
  const unclear = (): ToolsAnswer => ({ ok: false, reason: t('Nachholen: Probe ohne klares Ergebnis, dieser Lauf ohne Nachholen') })

  async function read(): Promise<Saved> {
    try {
      const v = JSON.parse(await readFile(file, 'utf8'))
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
    } catch {
      return {}
    }
  }

  return {
    async can(provider: ProviderId, model: string, serverUrl?: string): Promise<ToolsAnswer> {
      // The provider is the cause here (one outside TOOL_PROVIDERS), not the model.
      if (!TOOL_PROVIDERS.includes(provider)) return { ok: false, reason: t('Werkzeuge mit diesem Anbieter noch nicht möglich') }
      if (provider !== 'ollama' && provider !== 'lmstudio') return { ok: true }
      const key = `${provider}|${model}`
      const saved = await read()
      const e = saved[key]
      if (e && typeof e.ok === 'boolean' && typeof e.at === 'number' && (e.ok || (e.at <= now() && now() - e.at <= NO_DAYS * 86_400_000))) return e.ok ? { ok: true } : no()
      let ok: boolean
      try {
        const step = await probe(provider, model, serverUrl)
        if (step.calls.some((c) => c.name === 'ping')) ok = true
        else return unclear()
      } catch (err) {
        // Only the provider's own words, so a model named "functionary" or "toolace" does not count.
        const text = /HTTP 400: ([\s\S]*)/.exec((err as Error).message ?? '')?.[1] ?? ''
        if (/does not support tools|tools? (?:is|are) not supported|tool_choice|function call/i.test(text)) ok = false
        else return unclear()
      }
      // The cache is best effort: a failed write must not fail the run.
      try {
        await mkdir(dirname(file), { recursive: true })
        await writeFileAtomic(file, JSON.stringify({ ...saved, [key]: { ok, at: now() } }))
      } catch {}
      return ok ? { ok: true } : no()
    }
  }
}
