import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp } from '../data/http.ts'
import { chat, chatHttp, readChat, stripThinking, type ChatRequest } from './llm.ts'

const msgs: ChatRequest['messages'] = [
  { role: 'system', content: 'Regeln' },
  { role: 'user', content: 'Fakten' },
  { role: 'assistant', content: 'Bericht' },
  { role: 'user', content: 'weiter' }
]
const req = (provider: ChatRequest['provider'], extra: Partial<ChatRequest> = {}): ChatRequest => ({ provider, model: 'm', messages: msgs, maxTokens: 100, ...extra })
const body = (init: { body?: string }) => JSON.parse(init.body ?? '{}')
const reply = (status: number, b: unknown) => ({ status, ok: status < 300, json: async () => b, text: async () => JSON.stringify(b), setCookies: [] })

test('anthropic request has the version header and no temperature', () => {
  const { url, init } = chatHttp(req('anthropic'), 'KEY')
  assert.equal(url, 'https://api.anthropic.com/v1/messages')
  assert.equal(init.headers?.['anthropic-version'], '2026-10-21')
  assert.equal(init.headers?.['x-api-key'], 'KEY')
  const b = body(init)
  assert.equal(b.system, 'Regeln')
  assert.equal(b.max_tokens, 100)
  assert.equal('temperature' in b, false)
  assert.deepEqual(b.messages.map((m: { role: string }) => m.role), ['user', 'assistant', 'user'])
})

test('openai uses max_completion_tokens, local servers max_tokens', () => {
  const o = chatHttp(req('openai'), 'KEY')
  assert.equal(o.url, 'https://api.openai.com/v1/chat/completions')
  assert.equal(o.init.headers?.Authorization, 'Bearer KEY')
  assert.equal(body(o.init).max_completion_tokens, 100)
  const l = chatHttp(req('ollama'), null)
  assert.equal(l.url, 'http://localhost:11434/v1/chat/completions')
  assert.equal(body(l.init).max_tokens, 100)
  assert.equal(l.init.headers?.Authorization, undefined)
  assert.equal(chatHttp(req('deepseek'), 'K').url, 'https://api.deepseek.com/chat/completions')
  assert.equal(chatHttp(req('qwen'), 'K').url, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions')
})

test('local servers wait longer than cloud providers', () => {
  assert.equal(chatHttp(req('openai'), 'K').init.timeoutMs, 300_000)
  assert.equal(chatHttp(req('lmstudio'), null).init.timeoutMs, 900_000)
})

test('lmstudio url drops a trailing /v1', () => {
  assert.equal(chatHttp(req('lmstudio', { serverUrl: 'http://localhost:1234/v1' }), null).url, 'http://localhost:1234/v1/chat/completions')
})

test('google request maps assistant to model', () => {
  const { url, init } = chatHttp(req('google'), 'KEY')
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/m:generateContent')
  assert.equal(init.headers?.['x-goog-api-key'], 'KEY')
  const b = body(init)
  assert.equal(b.systemInstruction.parts[0].text, 'Regeln')
  assert.deepEqual(b.contents.map((c: { role: string }) => c.role), ['user', 'model', 'user'])
  assert.equal(b.generationConfig.maxOutputTokens, 100)
})

test('readChat reads each format', () => {
  assert.deepEqual(readChat('anthropic', { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'A' }], stop_reason: 'max_tokens', usage: { input_tokens: 3, output_tokens: 4 } }), { text: 'A', stop: 'length', tokensIn: 3, tokensOut: 4 })
  assert.deepEqual(readChat('openai', { choices: [{ message: { content: 'B' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 2 } }), { text: 'B', stop: 'end', tokensIn: 1, tokensOut: 2 })
  assert.deepEqual(
    readChat('google', { candidates: [{ content: { parts: [{ text: 'x', thought: true }, { text: 'C' }] }, finishReason: 'SAFETY' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 6 } }),
    { text: 'C', stop: 'refusal', tokensIn: 5, tokensOut: 6 }
  )
})

test('stripThinking removes think blocks', () => {
  assert.equal(stripThinking('<think>abc</think>\nBericht'), 'Bericht')
  assert.equal(stripThinking('<thinking>a</thinking>B'), 'B')
  assert.equal(stripThinking('<think>nur denken'), '')
})

test('chat hides the key in an error', async () => {
  const key = 'sk-0123456789abcdefghij'
  setHttp(async () => reply(401, { error: { message: `Incorrect API key provided: ${key}` } }))
  await assert.rejects(chat(req('openai'), key), (e: Error) => !e.message.includes(key) && /\*\*\*/.test(e.message) && /401/.test(e.message))
})

test('an empty answer is an error', async () => {
  setHttp(async () => reply(200, { choices: [{ message: { content: '<think>x</think>' }, finish_reason: 'stop' }] }))
  await assert.rejects(chat(req('lmstudio'), null), /keinen Text|no text/)
})

test('length without text has its own error', async () => {
  setHttp(async () => reply(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }] }))
  await assert.rejects(chat(req('openai'), 'K'), /Längengrenze|length limit/)
})

test('a refusal is an error', async () => {
  setHttp(async () => reply(200, { content: [], stop_reason: 'refusal' }))
  await assert.rejects(chat(req('anthropic'), 'K'), /abgelehnt|declined/)
})

test('a good answer comes back without its thinking', async () => {
  setHttp(async () => reply(200, { choices: [{ message: { content: '<think>x</think>Text' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 2 } }))
  assert.deepEqual(await chat(req('ollama'), null), { text: 'Text', stop: 'end', tokensIn: 1, tokensOut: 2 })
})

test('a local model goes through the transport for long waits, a cloud model through http()', async () => {
  const used: string[] = []
  setHttp(async () => (used.push('http'), reply(200, { choices: [{ message: { content: 'aus http' }, finish_reason: 'stop' }] })))
  const long = async () => (used.push('long'), reply(200, { choices: [{ message: { content: 'aus long' }, finish_reason: 'stop' }] }))
  assert.equal((await chat(req('lmstudio'), null, long)).text, 'aus long')
  assert.equal((await chat(req('openai'), 'K', long)).text, 'aus http')
  assert.deepEqual(used, ['long', 'http'])
})
