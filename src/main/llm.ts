// Language models for the own analysis, without a package (design 2026-12-10, "Modell-Anschluss"): three formats –
// OpenAI-compatible (OpenAI, DeepSeek, Qwen, Ollama, LM Studio), Anthropic, Google. `chat` for text, `chatTools` for
// tool calls (stage 1c). Main process only: keys never reach the window, and errors are scrubbed of them.
// No electron import, so node --test can load it.
import { http, neverSent, pauseLeft, type Http, type HttpInit } from '../data/http.ts'
import { hideSecrets, LMSTUDIO_URL, OLLAMA_URL, serverRoot, type ProviderId } from '../shared/agents.ts'
import { t } from '../shared/i18n.ts'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}
export interface ChatRequest {
  provider: ProviderId
  model: string
  messages: ChatMessage[]
  maxTokens: number
  serverUrl?: string
  /** Less thinking, for the OpenAI-style servers only; documented by Ollama, measured with llama-server, unknown for LM Studio. */
  effort?: 'low'
}
export interface ChatResult {
  text: string
  stop: 'end' | 'length' | 'refusal' | 'other'
  tokensIn: number
  tokensOut: number
}

const OPENAI_STYLE: Partial<Record<ProviderId, string>> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  deepseek: 'https://api.deepseek.com/chat/completions',
  qwen: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions'
}
const LOCAL = (p: ProviderId): boolean => p === 'ollama' || p === 'lmstudio'

const systemText = (m: ChatMessage[]): string => m.filter((x) => x.role === 'system').map((x) => x.content).join('\n\n')
const turns = (m: ChatMessage[]): ChatMessage[] => m.filter((x) => x.role !== 'system')

/** The request for a provider: address, headers and body. */
export function chatHttp(req: ChatRequest, key: string | null): { url: string; init: HttpInit } {
  // Cloud: Google closes an unstreamed answer after 10 minutes.
  const timeoutMs = LOCAL(req.provider) ? 1_800_000 : 600_000
  // A redirect would take the key along to wherever it points.
  const redirect = 'manual' as const
  const json = { 'content-type': 'application/json' }
  if (req.provider === 'anthropic') {
    // API version 2026-10-21 refuses temperature, top_p and top_k: none are sent.
    const body = { model: req.model, max_tokens: req.maxTokens, system: systemText(req.messages), messages: turns(req.messages) }
    return {
      url: 'https://api.anthropic.com/v1/messages',
      init: { method: 'POST', timeoutMs, redirect, body: JSON.stringify(body), headers: { ...json, 'x-api-key': key ?? '', 'anthropic-version': '2026-10-21' } }
    }
  }
  if (req.provider === 'google') {
    const body = {
      systemInstruction: { parts: [{ text: systemText(req.messages) }] },
      contents: turns(req.messages).map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { maxOutputTokens: req.maxTokens }
    }
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(req.model)}:generateContent`,
      init: { method: 'POST', timeoutMs, redirect, body: JSON.stringify(body), headers: { ...json, 'x-goog-api-key': key ?? '' } }
    }
  }
  const url = LOCAL(req.provider)
    ? serverRoot(req.serverUrl || (req.provider === 'ollama' ? OLLAMA_URL : LMSTUDIO_URL)) + '/v1/chat/completions'
    : (OPENAI_STYLE[req.provider] as string)
  // OpenAI's reasoning models take only max_completion_tokens; the compatible servers know max_tokens.
  const limit = req.provider === 'openai' ? { max_completion_tokens: req.maxTokens } : { max_tokens: req.maxTokens }
  return {
    url,
    init: {
      method: 'POST',
      timeoutMs,
      ...(!LOCAL(req.provider) && { redirect }),
      body: JSON.stringify({ model: req.model, messages: req.messages, ...limit, ...(req.effort && { reasoning_effort: req.effort }) }),
      headers: LOCAL(req.provider) ? json : { ...json, Authorization: `Bearer ${key ?? ''}` }
    }
  }
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' ? (v as Record<string, any>) : {})

/** Text, why it stopped, and the tokens counted, from a provider's answer. */
export function readChat(provider: ProviderId, body: unknown): ChatResult {
  const b = obj(body)
  if (provider === 'anthropic') {
    const text = (Array.isArray(b.content) ? b.content : []).filter((c: any) => c?.type === 'text' && typeof c.text === 'string').map((c: any) => c.text).join('')
    const stop = b.stop_reason === 'end_turn' ? 'end' : b.stop_reason === 'max_tokens' ? 'length' : b.stop_reason === 'refusal' ? 'refusal' : 'other'
    return { text, stop, tokensIn: num(b.usage?.input_tokens), tokensOut: num(b.usage?.output_tokens) }
  }
  if (provider === 'google') {
    const c = obj(Array.isArray(b.candidates) ? b.candidates[0] : null)
    const parts = Array.isArray(c.content?.parts) ? c.content.parts : []
    const text = parts.filter((p: any) => !p?.thought && typeof p?.text === 'string').map((p: any) => p.text).join('')
    const r = c.finishReason
    const stop = r === 'STOP' ? 'end' : r === 'MAX_TOKENS' ? 'length' : r === 'SAFETY' || r === 'PROHIBITED_CONTENT' ? 'refusal' : 'other'
    return { text, stop, tokensIn: num(b.usageMetadata?.promptTokenCount), tokensOut: num(b.usageMetadata?.candidatesTokenCount) + num(b.usageMetadata?.thoughtsTokenCount) }
  }
  const choice = obj(Array.isArray(b.choices) ? b.choices[0] : null)
  const content = choice.message?.content
  const r = choice.finish_reason
  const stop = r === 'stop' ? 'end' : r === 'length' ? 'length' : r === 'content_filter' ? 'refusal' : 'other'
  return { text: typeof content === 'string' ? content : '', stop, tokensIn: num(b.usage?.prompt_tokens), tokensOut: num(b.usage?.completion_tokens) }
}

/** Local reasoning models write their thinking into the text: it is no part of the report. */
export function stripThinking(text: string): string {
  const parts: string[] = []
  // An end tag missing once is missing for all later ones: never searched for again.
  const missing = new Set<string>()
  let at = 0
  for (const m of text.matchAll(/<(think|thinking)>/g)) {
    if (m.index < at || missing.has(m[1])) continue
    const end = text.indexOf(`</${m[1]}>`, m.index)
    if (end < 0) {
      missing.add(m[1])
      continue
    }
    parts.push(text.slice(at, m.index))
    at = end + m[1].length + 3
  }
  return (parts.join('') + text.slice(at)).replace(/<(think|thinking)>[\s\S]*$/, '').trim()
}

/** Over three times the longest real answer (32 000 tokens, about 110 000 characters). */
const MAX_ANSWER = 400_000

const LABEL: Record<ProviderId, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  ollama: 'Ollama',
  lmstudio: 'LM Studio'
}

/** What a failed request cost: the tokens of an answer without usable text, 'none' when surely nothing was computed; undefined: nobody knows. */
export type Cost = { in: number; out: number } | 'none'
export const costOf = (e: unknown): Cost | undefined => (e as { cost?: Cost } | null)?.cost
const failed = (text: string, cost?: Cost): Error => Object.assign(new Error(text), { cost })
/** An answer that is no use; without a token count it may have been cut off on the way. */
const useless = (text: string, a: { tokensIn: number; tokensOut: number }): Error =>
  failed(text, a.tokensIn + a.tokensOut > 0 ? { in: a.tokensIn, out: a.tokensOut } : undefined)

/** Sends one request and gives the parsed answer; transport and HTTP errors become a message without the key. */
async function send(provider: ProviderId, url: string, init: HttpInit, key: string | null, longWait?: Http): Promise<unknown> {
  const hide = (s: string) => hideSecrets(s, { API_KEY: key ?? '' })
  let res
  try {
    res = await (LOCAL(provider) && longWait ? longWait(url, init) : http(url, init, longWait))
  } catch (e) {
    throw failed(hide(`${LABEL[provider]}: ${(e as Error).message}`), neverSent(e) ? 'none' : undefined)
  }
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    const b = obj(body)
    const message = res.status >= 300 && res.status < 400
      ? t('Die Anfrage wurde umgeleitet. KandleOS folgt dem nicht, damit dein API-Key nicht woanders landet.')
      : String(b.error?.message ?? b.error ?? b.message ?? '').slice(0, 300)
    // Refused, or overloaded (503, 529). Behind any other 5xx (a gateway's timeout) the model may have done the work.
    const refused = res.status < 500 || res.status === 503 || res.status === 529
    throw failed(hide(`${LABEL[provider]} HTTP ${res.status}${message ? ': ' + message : ''}`), refused ? 'none' : undefined)
  }
  return body
}

/**
 * One request; fails with a readable message (without the key) when the model gives no usable text. `longWait` carries
 * it on the PC: Node's fetch gives up after 300 s without a first byte, a long answer needs more (analysis.ts).
 */
export async function chat(req: ChatRequest, key: string | null, longWait?: Http): Promise<ChatResult> {
  const { url, init } = chatHttp(req, key)
  const result = readChat(req.provider, await send(req.provider, url, init, key, longWait))
  if (result.stop === 'refusal') throw useless(t('Das Modell hat die Anfrage abgelehnt'), result)
  // The patterns that read an answer afterwards (rating.ts, numberCheck.ts) take their time over endless spaces.
  const text = stripThinking(result.text).replace(/(\s{100})\s+/g, '$1')
  if (text.length > MAX_ANSWER) throw useless(t('Die Antwort des Modells ist zu lang und wurde verworfen'), result)
  if (!text)
    throw useless(result.stop === 'length' ? t('Das Modell hat die Längengrenze erreicht, bevor es Text geschrieben hat') : t('Das Modell hat keinen Text geliefert'), result)
  return { ...result, text }
}

/**
 * Waits while http() pauses the provider after a 429 (30 s, up to 5 min), so the write after a refused follow-up step
 * is not refused at once too; ends early on a cancel.
 */
export async function waitForPause(
  req: Pick<ChatRequest, 'provider' | 'model' | 'serverUrl'>,
  cancelled: () => boolean,
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
): Promise<void> {
  const { url } = chatHttp({ ...req, messages: [], maxTokens: 0 }, null)
  for (let left = pauseLeft(url); left > 0 && !cancelled(); left = pauseLeft(url)) await sleep(Math.min(left, 500))
}

export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}
export interface ToolCall {
  name: string
  args: unknown
}
export interface ToolStep {
  calls: ToolCall[]
  text: string
  stop: ChatResult['stop'] | 'tools'
  tokensIn: number
  tokensOut: number
}
export interface ToolRequest extends ChatRequest {
  tools: ToolSpec[]
  timeoutMs: number
}

export const TOOL_PROVIDERS: ProviderId[] = ['anthropic', 'openai', 'google', 'deepseek', 'qwen', 'ollama', 'lmstudio']

// Google's Schema subset has no additionalProperties.
export const googleSchema = (s: unknown): unknown =>
  Array.isArray(s)
    ? s.map(googleSchema)
    : s && typeof s === 'object'
      ? Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'additionalProperties').map(([k, v]) => [k, googleSchema(v)]))
      : s

/** The chat request plus the tools. No tool_choice: Anthropic's newer models refuse a forced one, Ollama knows none. */
export function toolHttp(req: ToolRequest, key: string | null): { url: string; init: HttpInit } {
  const { url, init } = chatHttp(req, key)
  const tools =
    req.provider === 'anthropic'
      ? req.tools.map((x) => ({ name: x.name, description: x.description, input_schema: x.parameters }))
      : req.provider === 'google'
        ? [{ functionDeclarations: req.tools.map((x) => ({ name: x.name, description: x.description, parameters: googleSchema(x.parameters) })) }]
        : req.tools.map((x) => ({ type: 'function', function: { name: x.name, description: x.description, parameters: x.parameters } }))
  return { url, init: { ...init, timeoutMs: req.timeoutMs, body: JSON.stringify({ ...JSON.parse(init.body as string), tools }) } }
}

// Ollama may send arguments as an object instead of a JSON string.
const parseArgs = (a: unknown): unknown => {
  if (typeof a !== 'string') return a && typeof a === 'object' ? a : null
  try {
    return JSON.parse(a)
  } catch {
    return null
  }
}

/** Tool calls, text, why it stopped and the tokens, from a provider's answer. The arguments are not checked here. */
export function readToolStep(provider: ProviderId, body: unknown): ToolStep {
  const b = obj(body)
  const result = readChat(provider, body)
  let calls: ToolCall[] = []
  let tools = false
  if (provider === 'anthropic') {
    const blocks: any[] = Array.isArray(b.content) ? b.content : []
    calls = blocks.filter((c) => c?.type === 'tool_use' && typeof c.name === 'string').map((c) => ({ name: c.name, args: c.input ?? null }))
    tools = b.stop_reason === 'tool_use'
  } else if (provider === 'google') {
    const c = obj(Array.isArray(b.candidates) ? b.candidates[0] : null)
    const parts: any[] = Array.isArray(c.content?.parts) ? c.content.parts : []
    const asObject = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null)
    calls = parts.filter((p) => typeof p?.functionCall?.name === 'string').map((p) => ({ name: p.functionCall.name, args: asObject(p.functionCall.args) }))
    // finishReason is STOP even with calls.
    tools = calls.length > 0
  } else {
    const choice = obj(Array.isArray(b.choices) ? b.choices[0] : null)
    const list: any[] = Array.isArray(choice.message?.tool_calls) ? choice.message.tool_calls : []
    calls = list.filter((c) => typeof c?.function?.name === 'string').map((c) => ({ name: c.function.name, args: parseArgs(c.function.arguments) }))
    tools = choice.finish_reason === 'tool_calls'
  }
  return { calls, text: stripThinking(result.text), stop: tools ? 'tools' : result.stop, tokensIn: result.tokensIn, tokensOut: result.tokensOut }
}

/** One step with tools: an empty answer without calls is no error (the follow-up then ends), a refusal is. */
export async function chatTools(req: ToolRequest, key: string | null, longWait?: Http): Promise<ToolStep> {
  const { url, init } = toolHttp(req, key)
  const step = readToolStep(req.provider, await send(req.provider, url, init, key, longWait))
  if (step.stop === 'refusal') throw useless(t('Das Modell hat die Anfrage abgelehnt'), step)
  return step
}

/**
 * The context length a local model is loaded with, as LM Studio reports it (GET /api/v0/models: `state` and
 * `loaded_context_length` of the loaded model); null for Ollama (not asked), cloud providers and any failure.
 */
export async function contextLength(provider: ProviderId, model: string, serverUrl?: string): Promise<number | null> {
  if (provider !== 'lmstudio') return null
  try {
    const res = await http(serverRoot(serverUrl || LMSTUDIO_URL) + '/api/v0/models', { timeoutMs: 5000 })
    if (!res.ok) return null
    const list = ((await res.json()) as { data?: unknown } | null)?.data
    if (!Array.isArray(list)) return null
    const m = list.find((x) => x?.id === model && x.state === 'loaded')
    const n: unknown = m?.loaded_context_length
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null
  } catch {
    return null
  }
}
