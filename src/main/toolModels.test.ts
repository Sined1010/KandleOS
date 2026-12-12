import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createToolModels } from './toolModels.ts'
import type { ToolStep } from './llm.ts'

const step = (over: Partial<ToolStep> = {}): ToolStep => ({ calls: [], text: '', stop: 'end', tokensIn: 1, tokensOut: 1, ...over })
const ping = step({ calls: [{ name: 'ping', args: {} }], stop: 'tools' })

async function setup(answers: Array<ToolStep | Error>, now = () => Date.now()) {
  const file = join(await mkdtemp(join(tmpdir(), 'kandleos-tools-')), 'sub', 'toolModels.json')
  let n = 0
  const probe = async () => {
    const a = answers[Math.min(n++, answers.length - 1)]
    if (a instanceof Error) throw a
    return a
  }
  return { file, calls: () => n, models: createToolModels(file, probe, now) }
}

test('cloud providers need no probe', async () => {
  const s = await setup([ping])
  assert.deepEqual(await s.models.can('anthropic', 'm'), { ok: true })
  const g = await s.models.can('google', 'm')
  assert.equal(g.ok, false)
  // The provider is the cause, not the model.
  assert.match(g.ok ? '' : g.reason, /^(Werkzeuge mit diesem Anbieter noch nicht möglich|Tools are not available with this provider yet)$/)
  assert.equal(s.calls(), 0)
})

test('a local model is probed once', async () => {
  const s = await setup([ping])
  assert.deepEqual(await s.models.can('ollama', 'm'), { ok: true })
  assert.deepEqual(await s.models.can('ollama', 'm'), { ok: true })
  assert.equal(s.calls(), 1)
})

test('a text-only answer is not remembered', async () => {
  const s = await setup([step({ text: 'hi' })])
  const r = await s.models.can('lmstudio', 'm')
  assert.equal(r.ok, false)
  await s.models.can('lmstudio', 'm')
  assert.equal(s.calls(), 2)
})

test('HTTP 400 about tools is remembered as no', async () => {
  const s = await setup([new Error('LM Studio HTTP 400: model does not support tools')])
  assert.equal((await s.models.can('lmstudio', 'm')).ok, false)
  assert.equal((await s.models.can('lmstudio', 'm')).ok, false)
  assert.equal(s.calls(), 1)
})

test('Ollama\'s "does not support tools" is remembered as no', async () => {
  const s = await setup([new Error('Ollama HTTP 400: registry.ollama.ai/library/gemma3:4b does not support tools')])
  await s.models.can('ollama', 'gemma3:4b')
  assert.equal((await s.models.can('ollama', 'gemma3:4b')).ok, false)
  assert.equal(s.calls(), 1)
})

test('an unrelated HTTP 400 that only names a model with "function" or "tool" is not remembered', async () => {
  for (const m of ['LM Studio HTTP 400: model "functionary-small-v3" failed to load', 'Ollama HTTP 400: toolace-8b: context length exceeded', 'Ollama HTTP 400'] ) {
    const s = await setup([new Error(m)])
    assert.equal((await s.models.can('ollama', 'x')).ok, false)
    await s.models.can('ollama', 'x')
    assert.equal(s.calls(), 2, m)
  }
})

test('HTTP 429 is not remembered', async () => {
  const s = await setup([new Error('Ollama HTTP 429: too many tool calls')])
  assert.equal((await s.models.can('ollama', 'm')).ok, false)
  await s.models.can('ollama', 'm')
  assert.equal(s.calls(), 2)
})

test('a remembered no expires after 30 days', async () => {
  const s = await setup([ping])
  await s.models.can('ollama', 'x') // creates the folder
  await writeFile(s.file, JSON.stringify({ 'ollama|m': { ok: false, at: Date.now() - 31 * 86_400_000 } }))
  assert.deepEqual(await s.models.can('ollama', 'm'), { ok: true })
  assert.equal(s.calls(), 2)
})

test('a connection error is not remembered', async () => {
  const s = await setup([new Error('fetch failed')])
  assert.equal((await s.models.can('ollama', 'm')).ok, false)
  await s.models.can('ollama', 'm')
  assert.equal(s.calls(), 2)
  assert.equal(await readFile(s.file, 'utf8').catch(() => ''), '')
})

test('a broken file counts as empty', async () => {
  const s = await setup([ping])
  await s.models.can('ollama', 'x')
  await writeFile(s.file, '{not json')
  assert.deepEqual(await s.models.can('ollama', 'm'), { ok: true })
  assert.equal(s.calls(), 2)
})

test('a failed cache write still returns the answer', async () => {
  const d = await mkdtemp(join(tmpdir(), 'kandleos-tools-'))
  const blocker = join(d, 'blocker')
  await writeFile(blocker, 'x')
  const calls: number[] = []
  const m = createToolModels(join(blocker, 'sub', 'toolModels.json'), async () => (calls.push(1), ping))
  assert.deepEqual(await m.can('ollama', 'm'), { ok: true })
})

test('HTTP 4000 and 401 about tools are not remembered', async () => {
  for (const msg of ['Ollama HTTP 4000: tool', 'Ollama HTTP 401: tool']) {
    const s = await setup([new Error(msg)])
    assert.equal((await s.models.can('ollama', 'm')).ok, false)
    await s.models.can('ollama', 'm')
    assert.equal(s.calls(), 2)
  }
})

test('a remembered no with a future time is probed again', async () => {
  const s = await setup([ping])
  await s.models.can('ollama', 'x')
  await writeFile(s.file, JSON.stringify({ 'ollama|m': { ok: false, at: Date.now() + 86_400_000 } }))
  assert.deepEqual(await s.models.can('ollama', 'm'), { ok: true })
})
