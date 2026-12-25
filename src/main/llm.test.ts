import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quick } from '../shared/testQuick.ts'
import { fetchHttp, netError, setHttp } from '../data/http.ts'
import { chat, chatHttp, chatTools, contextLength, costOf, readChat, readToolStep, stripThinking, toolHttp, googleSchema, waitForPause, type ChatRequest, type ToolRequest } from './llm.ts'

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
  assert.equal(chatHttp(req('openai'), 'K').init.timeoutMs, 600_000)
  assert.equal(chatHttp(req('lmstudio'), null).init.timeoutMs, 1_800_000)
})

const CLOUD = ['anthropic', 'openai', 'google', 'deepseek', 'qwen'] as const

test('cloud requests never follow a redirect: chatHttp sets redirect manual for all five, not for local servers', () => {
  for (const p of CLOUD) {
    assert.equal(chatHttp(req(p), 'K').init.redirect, 'manual', p)
    assert.equal(toolHttp(toolReq(p), 'K').init.redirect, 'manual', p)
  }
  for (const p of ['ollama', 'lmstudio'] as const) assert.equal(chatHttp(req(p), null).init.redirect, undefined, p)
})

test('a 307 from a provider is an error, and no second request carries the key', async () => {
  const sent: string[] = []
  // As the phone's transport: it follows by itself, headers included, unless told not to.
  setHttp(async (url, init) => {
    sent.push(url)
    if (init.redirect !== 'manual') sent.push('https://elsewhere.example/')
    return reply(307, null)
  })
  try {
    for (const p of CLOUD)
      for (const ask of [() => chat(req(p), 'test-key'), () => chatTools(toolReq(p), 'test-key')]) {
        sent.length = 0
        await assert.rejects(ask(), (e: Error) => /HTTP 307: .*(umgeleitet|redirected)/.test(e.message) && !/test-key/.test(e.message))
        assert.equal(sent.length, 1, p)
      }
  } finally {
    setHttp(fetchHttp)
  }
})

test('a local request asks for less thinking only when told to', () => {
  assert.equal(body(chatHttp(req('lmstudio', { effort: 'low' }), null).init).reasoning_effort, 'low')
  assert.ok(!('reasoning_effort' in body(chatHttp(req('lmstudio'), null).init)))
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

test('a failed request says what it cost: the tokens of an answer without text, none when nothing was computed, else unknown', async () => {
  const cost = async (answer: () => Promise<ReturnType<typeof reply>>, ask: () => Promise<unknown> = () => chat(req('anthropic'), 'K')) => {
    setHttp(answer)
    return costOf(await ask().then(() => assert.fail('no error'), (e) => e))
  }
  const usage = { input_tokens: 700, output_tokens: 80 }
  assert.deepEqual(await cost(async () => reply(200, { content: [], stop_reason: 'max_tokens', usage })), { in: 700, out: 80 })
  assert.deepEqual(await cost(async () => reply(200, { content: [], stop_reason: 'refusal', usage })), { in: 700, out: 80 })
  assert.deepEqual(await cost(async () => reply(200, { content: [], stop_reason: 'refusal', usage }), () => chatTools(toolReq('anthropic'), 'K')), { in: 700, out: 80 })
  // Google counts the thinking apart, and bills it: often it is all there is when the limit was hit.
  assert.deepEqual(await cost(async () => reply(200, { candidates: [{ finishReason: 'MAX_TOKENS' }], usageMetadata: { promptTokenCount: 5, thoughtsTokenCount: 900 } }), () => chat(req('google'), 'K')), { in: 5, out: 900 })
  assert.equal(await cost(async () => { throw netError('', 'UnknownHostException') }), 'none')
  for (const status of [400, 401, 503, 529]) assert.equal(await cost(async () => reply(status, null)), 'none', String(status))
  for (const answer of [async () => { throw netError('unexpected end of stream', 'IOException') }, async () => reply(504, null), async () => reply(200, null)])
    assert.equal(await cost(answer), undefined)
  setHttp(fetchHttp)
})

test('a good answer comes back without its thinking', async () => {
  setHttp(async () => reply(200, { choices: [{ message: { content: '<think>x</think>Text' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 2 } }))
  assert.deepEqual(await chat(req('ollama'), null), { text: 'Text', stop: 'end', tokensIn: 1, tokensOut: 2 })
})

test('the PC sends every model through the transport for long waits, the phone through http(); a cloud 429 still pauses', async () => {
  const used: string[] = []
  setHttp(async () => (used.push('http'), reply(200, { choices: [{ message: { content: 'aus http' }, finish_reason: 'stop' }] })))
  const long = async () => (used.push('long'), reply(200, { choices: [{ message: { content: 'aus long' }, finish_reason: 'stop' }] }))
  assert.equal((await chat(req('lmstudio'), null, long)).text, 'aus long')
  assert.equal((await chat(req('openai'), 'K', long)).text, 'aus long')
  assert.equal((await chat(req('openai'), 'K')).text, 'aus http')
  assert.deepEqual(used, ['long', 'long', 'http'])
  // Refused once: the next request is answered by the pause, not sent.
  const refuse = async () => (used.push('429'), reply(429, { error: { message: 'rate limited' } }))
  await assert.rejects(chat(req('openai'), 'K', refuse), /429/)
  await assert.rejects(chat(req('openai'), 'K', refuse), /429/)
  assert.deepEqual(used.slice(3), ['429'])
  setHttp(fetchHttp)
})

const tools: ToolRequest['tools'] = [{ name: 'quote', description: 'Kurs', parameters: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'], additionalProperties: false } }]
const toolReq = (provider: ChatRequest['provider']): ToolRequest => ({ ...req(provider), tools, timeoutMs: 60_000 })

test('toolHttp adds anthropic tools', () => {
  const { url, init } = toolHttp(toolReq('anthropic'), 'KEY')
  assert.equal(url, 'https://api.anthropic.com/v1/messages')
  const b = body(init)
  assert.deepEqual(b.tools[0], { name: 'quote', description: 'Kurs', input_schema: tools[0].parameters })
  assert.equal('tool_choice' in b, false)
  assert.equal(b.max_tokens, 100)
  assert.equal(b.system, 'Regeln')
  assert.equal(init.timeoutMs, 60_000)
})

test('toolHttp adds openai-style tools for lmstudio', () => {
  const { url, init } = toolHttp(toolReq('lmstudio'), null)
  assert.ok(url.endsWith('/v1/chat/completions'))
  const b = body(init)
  assert.equal(b.tools[0].type, 'function')
  assert.deepEqual(b.tools[0].function, { name: 'quote', description: 'Kurs', parameters: tools[0].parameters })
  assert.equal('tool_choice' in b, false)
  assert.equal(b.max_tokens, 100)
})

const noAdditional = { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] }

test('toolHttp sends Google function declarations', () => {
  const { url, init } = toolHttp(toolReq('google'), 'K')
  assert.equal(url, chatHttp(req('google'), 'K').url)
  assert.equal(init.timeoutMs, 60_000)
  const b = body(init)
  assert.deepEqual(b.tools, [{ functionDeclarations: tools.map((x) => ({ name: x.name, description: x.description, parameters: noAdditional })) }])
  assert.equal('toolConfig' in b, false)
})

test('googleSchema drops additionalProperties at every level', () => {
  const s = { type: 'object', properties: { a: { type: 'object', properties: {}, additionalProperties: false } }, required: ['a'], additionalProperties: false }
  assert.deepEqual(googleSchema(s), { type: 'object', properties: { a: { type: 'object', properties: {} } }, required: ['a'] })
})

test('readToolStep reads Google function calls', () => {
  const s = readToolStep('google', {
    candidates: [{ content: { parts: [{ text: 'x' }, { functionCall: { id: '8f2b', name: 'news', args: { symbol: 'MSFT' } }, thoughtSignature: 'abc' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 }
  })
  assert.deepEqual(s, { calls: [{ name: 'news', args: { symbol: 'MSFT' } }], text: 'x', stop: 'tools', tokensIn: 10, tokensOut: 5 })
})

test('Google without calls is a plain stop', () => {
  const s = readToolStep('google', { candidates: [{ content: { parts: [{ text: 'fertig' }] }, finishReason: 'STOP' }] })
  assert.deepEqual([s.calls, s.stop], [[], 'end'])
})

test('a malformed Google call ends the follow-up', () => {
  const s = readToolStep('google', { candidates: [{ finishReason: 'MALFORMED_FUNCTION_CALL' }] })
  assert.deepEqual([s.calls, s.stop], [[], 'other'])
  const part = (functionCall: unknown) => readToolStep('google', { candidates: [{ content: { parts: [{ functionCall }] }, finishReason: 'STOP' }] }).calls
  assert.deepEqual(part({ name: 'news' }), [{ name: 'news', args: null }])
  assert.deepEqual(part({ name: 'news', args: 'text' }), [{ name: 'news', args: null }])
})

test('readToolStep reads anthropic tool_use', () => {
  const s = readToolStep('anthropic', {
    content: [
      { type: 'thinking', thinking: 'geheim' },
      { type: 'text', text: 'Ich prüfe.' },
      { type: 'tool_use', id: 'a', name: 'quote', input: { symbol: 'AAPL' } },
      { type: 'tool_use', id: 'b', name: 'quote', input: { symbol: 'MSFT' } }
    ],
    stop_reason: 'tool_use',
    usage: { input_tokens: 7, output_tokens: 8 }
  })
  assert.deepEqual(s, { calls: [{ name: 'quote', args: { symbol: 'AAPL' } }, { name: 'quote', args: { symbol: 'MSFT' } }], text: 'Ich prüfe.', stop: 'tools', tokensIn: 7, tokensOut: 8 })
})

test('readToolStep reads openai tool_calls and bad json', () => {
  const s = readToolStep('openai', {
    choices: [{ message: { content: '<think>x</think>', tool_calls: [{ type: 'function', function: { name: 'quote', arguments: '{"symbol":"AAPL"}' } }, { type: 'function', function: { name: 'quote', arguments: '{bad' } }] }, finish_reason: 'tool_calls' }],
    usage: { prompt_tokens: 1, completion_tokens: 2 }
  })
  assert.deepEqual(s, { calls: [{ name: 'quote', args: { symbol: 'AAPL' } }, { name: 'quote', args: null }], text: '', stop: 'tools', tokensIn: 1, tokensOut: 2 })
})

test('readToolStep takes arguments already parsed (ollama)', () => {
  const s = readToolStep('ollama', { choices: [{ message: { content: null, tool_calls: [{ function: { name: 'quote', arguments: { symbol: 'AAPL' } } }] }, finish_reason: 'tool_calls' }] })
  assert.deepEqual(s.calls, [{ name: 'quote', args: { symbol: 'AAPL' } }])
})

test('chatTools returns no calls on empty text', async () => {
  setHttp(async () => reply(200, { choices: [{ message: { content: '' }, finish_reason: 'stop' }] }))
  assert.deepEqual(await chatTools(toolReq('openai'), 'K'), { calls: [], text: '', stop: 'end', tokensIn: 0, tokensOut: 0 })
})

test('chatTools hides the key in http errors', async () => {
  const key = 'sk-0123456789abcdefghij'
  setHttp(async () => reply(401, { error: { message: `Incorrect API key provided: ${key}` } }))
  await assert.rejects(chatTools(toolReq('openai'), key), (e: Error) => !e.message.includes(key) && /\*\*\*/.test(e.message) && /401/.test(e.message))
})

test('chatTools throws on a refusal', async () => {
  setHttp(async () => reply(200, { content: [], stop_reason: 'refusal' }))
  await assert.rejects(chatTools(toolReq('anthropic'), 'K'), /abgelehnt|declined/)
})

test('waitForPause waits while http() pauses the provider after a 429, and ends on a cancel', async () => {
  setHttp(async () => reply(429, { error: { message: 'rate limited' } }))
  const real = Date.now
  let now = 50_000_000
  Date.now = () => now
  try {
    await assert.rejects(chatTools(toolReq('anthropic'), 'K'), /Anthropic HTTP 429/)
    const slept: number[] = []
    const sleep = async (ms: number) => {
      slept.push(ms)
      now += ms
    }
    await waitForPause(req('anthropic'), () => false, sleep)
    assert.equal(slept.reduce((a, b) => a + b, 0), 30_000)
    assert.ok(slept.every((ms) => ms <= 500))
    // Asked again and refused: paused once more; a cancel ends the wait after one slice.
    await assert.rejects(chat(req('anthropic'), 'K'), /429/)
    slept.length = 0
    let n = 0
    await waitForPause(req('anthropic'), () => n++ > 0, sleep)
    assert.equal(slept.length, 1)
    // Other providers are not held up.
    await waitForPause(req('openai'), () => false, sleep)
    await waitForPause(req('lmstudio'), () => false, sleep)
    assert.equal(slept.length, 1)
  } finally {
    Date.now = real
    setHttp(fetchHttp)
  }
})

test('contextLength reads the loaded length from LM Studio, nothing else', async () => {
  const urls: string[] = []
  const list = (data: unknown) => async (url: string, init: { timeoutMs: number }) => (urls.push(`${url} ${init.timeoutMs}`), reply(200, { data }))
  const model = { id: 'openai/gpt-oss-20b', state: 'loaded', max_context_length: 131072, loaded_context_length: 8192 }
  try {
    setHttp(list([{ id: 'other', state: 'loaded', loaded_context_length: 4096 }, model]))
    assert.equal(await contextLength('lmstudio', 'openai/gpt-oss-20b', 'http://pc:1234/v1'), 8192)
    assert.deepEqual(urls, ['http://pc:1234/api/v0/models 5000'])
    assert.equal(await contextLength('lmstudio', 'openai/gpt-oss-20b'), 8192)
    assert.equal(urls[1], 'http://localhost:1234/api/v0/models 5000')
    for (const bad of [{ ...model, state: 'not-loaded' }, { ...model, loaded_context_length: '8192' }, { ...model, loaded_context_length: 0 }, { ...model, loaded_context_length: Infinity }, { ...model, id: 'x' }, null]) {
      setHttp(list([bad]))
      assert.equal(await contextLength('lmstudio', 'openai/gpt-oss-20b'), null, JSON.stringify(bad))
    }
    setHttp(list('nope'))
    assert.equal(await contextLength('lmstudio', 'openai/gpt-oss-20b'), null)
    setHttp(async () => reply(404, {}))
    assert.equal(await contextLength('lmstudio', 'openai/gpt-oss-20b'), null)
    setHttp(async () => { throw new Error('refused') })
    assert.equal(await contextLength('lmstudio', 'openai/gpt-oss-20b'), null)
    urls.length = 0
    setHttp(list([model]))
    assert.equal(await contextLength('ollama', 'openai/gpt-oss-20b'), null)
    assert.equal(await contextLength('anthropic', 'openai/gpt-oss-20b'), null)
    assert.deepEqual(urls, [])
  } finally {
    setHttp(fetchHttp)
  }
})

test('stripThinking on many opened and never closed blocks, and the same as before on odd ones', () => {
  quick('open', () => stripThinking('<think>'.repeat(300_000)))
  quick('mixed', () => stripThinking('<think>a</think><thinking>'.repeat(100_000)))
  for (const [text, want] of [['a<think>b</thinking>c</think>d', 'ad'], ['a<thinking>b<think>c</think>d', 'a'], ['<think>a</think>b<think>c</think>d<think>e', 'bd'], ['</think>x', '</think>x']]) assert.equal(stripThinking(text), want)
})

test('chat refuses an answer far beyond any real one, with its tokens, and shortens endless spaces', async () => {
  const answer = (content: string) => async () => ({ status: 200, ok: true, setCookies: [], text: async () => '', json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 7 } }) })
  const ask = (content: string) => chat({ provider: 'ollama', model: 'm', messages: [], maxTokens: 10 }, null, answer(content))
  const e = await ask('x'.repeat(400_001)).then(() => null, (x) => x)
  assert.deepEqual(costOf(e), { in: 5, out: 7 })
  assert.equal((await ask('x'.repeat(400_000))).text.length, 400_000)
  assert.equal((await ask('a' + ' '.repeat(300_000) + 'b' + '\n'.repeat(90) + 'c')).text, 'a' + ' '.repeat(100) + 'b' + '\n'.repeat(90) + 'c')
})
