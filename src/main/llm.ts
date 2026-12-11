// Language models for the own analysis, without a package (design 2026-12-10, "Modell-Anschluss"): three formats –
// OpenAI-compatible (OpenAI, DeepSeek, Qwen, Ollama, LM Studio), Anthropic, Google. Text only for now; stage 1c adds
// tools to ChatRequest. Main process only: keys never reach the window, and errors are scrubbed of them.
// No electron import, so node --test can load it.
import { http, type Http, type HttpInit } from '../data/http.ts'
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
  const timeoutMs = LOCAL(req.provider) ? 900_000 : 300_000
  const json = { 'content-type': 'application/json' }
  if (req.provider === 'anthropic') {
    // API version 2026-10-21 refuses temperature, top_p and top_k: none are sent.
    const body = { model: req.model, max_tokens: req.maxTokens, system: systemText(req.messages), messages: turns(req.messages) }
    return {
      url: 'https://api.anthropic.com/v1/messages',
      init: { method: 'POST', timeoutMs, body: JSON.stringify(body), headers: { ...json, 'x-api-key': key ?? '', 'anthropic-version': '2026-10-21' } }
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
      init: { method: 'POST', timeoutMs, body: JSON.stringify(body), headers: { ...json, 'x-goog-api-key': key ?? '' } }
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
      body: JSON.stringify({ model: req.model, messages: req.messages, ...limit }),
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
    return { text, stop, tokensIn: num(b.usageMetadata?.promptTokenCount), tokensOut: num(b.usageMetadata?.candidatesTokenCount) }
  }
  const choice = obj(Array.isArray(b.choices) ? b.choices[0] : null)
  const content = choice.message?.content
  const r = choice.finish_reason
  const stop = r === 'stop' ? 'end' : r === 'length' ? 'length' : r === 'content_filter' ? 'refusal' : 'other'
  return { text: typeof content === 'string' ? content : '', stop, tokensIn: num(b.usage?.prompt_tokens), tokensOut: num(b.usage?.completion_tokens) }
}

/** Local reasoning models write their thinking into the text: it is no part of the report. */
export const stripThinking = (text: string): string =>
  text
    .replace(/<(think|thinking)>[\s\S]*?<\/\1>/g, '')
    .replace(/<(think|thinking)>[\s\S]*$/, '')
    .trim()

const LABEL: Record<ProviderId, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  ollama: 'Ollama',
  lmstudio: 'LM Studio'
}

/**
 * One request; fails with a readable message (without the key) when the model gives no usable text. `longWait` carries
 * local models: Node's fetch gives up after 300 s without a first byte, a slow local model needs longer (analysis.ts).
 */
export async function chat(req: ChatRequest, key: string | null, longWait: Http = http): Promise<ChatResult> {
  const hide = (s: string) => hideSecrets(s, { API_KEY: key ?? '' })
  const { url, init } = chatHttp(req, key)
  let res
  try {
    res = await (LOCAL(req.provider) ? longWait : http)(url, init)
  } catch (e) {
    throw new Error(hide(`${LABEL[req.provider]}: ${(e as Error).message}`))
  }
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    const b = obj(body)
    const message = String(b.error?.message ?? b.error ?? b.message ?? '').slice(0, 300)
    throw new Error(hide(`${LABEL[req.provider]} HTTP ${res.status}${message ? ': ' + message : ''}`))
  }
  const result = readChat(req.provider, body)
  if (result.stop === 'refusal') throw new Error(t('Das Modell hat die Anfrage abgelehnt'))
  const text = stripThinking(result.text)
  if (!text)
    throw new Error(result.stop === 'length' ? t('Das Modell hat die Längengrenze erreicht, bevor es Text geschrieben hat') : t('Das Modell hat keinen Text geliefert'))
  return { ...result, text }
}
