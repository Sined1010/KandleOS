// Prices in USD per 1 million tokens, from the providers' own price lists; output includes the thinking.
// Only Anthropic and Google models have a row; every other model gets "cost not known".
import { fixed } from '../../renderer/src/lib/format.ts'
import type { NewAnalysis } from '../../main/analysisRun.ts'
import { modelName, providerName, runsLocally, type ProviderId } from '../agents.ts'
import { t } from '../i18n.ts'
import type { MethodId } from './coverage.ts'

const rows = (asOf: string, source: string, list: readonly (readonly [string, number, number])[]) => list.map(([key, i, o]) => [key, { in: i, out: o, asOf, source }] as const)

export const PRICES: Record<string, { in: number; out: number; asOf: string; source: string }> = Object.fromEntries([
  ...rows('2026-12-22', 'Anthropic API price list (platform.claude.com)', [
    ['anthropic/claude-opus-5-6', 4, 20],
    ['anthropic/claude-opus-5-5', 4, 20],
    ['anthropic/claude-fable-5-2', 8, 40],
    ['anthropic/claude-fable-5-1', 10, 50],
    ['anthropic/claude-sonnet-5-6', 2, 10],
    ['anthropic/claude-sonnet-5-5', 2, 10],
    ['anthropic/claude-sonnet-5', 2, 10]
  ]),
  ...rows('2026-12-24', 'Gemini API price list (aistudio.google.com), standard tier', [
    ['google/gemini-4-carbon', 4, 20],
    ['google/gemini-4-neon', 3, 15],
    ['google/gemini-helium', 1.5, 7.5],
    ['google/gemini-4-hydrogen', 1.5, 7.5],
    // Both Flash prices hold from 2027-01-01; until then Google takes half.
    ['google/gemini-3.8-flash', 1.5, 7.5],
    ['google/gemini-3.6-flash', 1.5, 7.5],
    // Prompts up to 200k tokens; no request of an analysis comes near that.
    ['google/gemini-3.1-pro-preview', 2, 12]
  ])
])

/** The cost of one analysis, estimated as the mean of the (up to 5) newest earlier runs of the same method and model. */
export function costText(provider: ProviderId, model: string, past: NewAnalysis[], method: MethodId): string {
  if (runsLocally(provider, model)) return t('Kostenlos, lokales Modell')
  const p = PRICES[`${provider}/${model}`]
  if (!p) return t('Kosten nicht bekannt')
  const runs = recent(provider, model, past, method)
  if (!runs.length) return t('Kosten nicht bekannt (noch kein Lauf)')
  const mean = runs.reduce((s, a) => s + (a.tokens.in / 1e6) * p.in + (a.tokens.out / 1e6) * p.out, 0) / runs.length
  return t('etwa {x} $ je Analyse', { x: fixed(mean, 2) })
}

/** The duration of one analysis from the same runs as costText; empty without an earlier run. */
export function durationText(provider: ProviderId, model: string, past: NewAnalysis[], method: MethodId): string {
  const runs = recent(provider, model, past, method)
  const sec = runs.reduce((s, a) => s + a.durationSec, 0) / runs.length
  if (!Number.isFinite(sec)) return ''
  return sec >= 120 ? t('dauert etwa {n} min', { n: fixed(Math.round(sec / 60), 0) }) : t('dauert etwa {n} s', { n: fixed(Math.round(sec), 0) })
}

/** Cost and duration of one analysis of `method`. */
export function costLine(provider: ProviderId, model: string, past: NewAnalysis[], method: MethodId): string {
  return [costText(provider, model, past, method), durationText(provider, model, past, method)].filter(Boolean).join(' · ')
}

/** The line before every start: the model, the cost and the duration of one analysis of `method`. */
export function startLine(provider: ProviderId, model: string, past: NewAnalysis[], method: MethodId): string {
  return `${t('Modell: {model} über {provider}', { model: modelName(model), provider: providerName(provider, model) })} · ${costLine(provider, model, past, method)}`
}

const recent = (provider: ProviderId, model: string, past: NewAnalysis[], method: MethodId): NewAnalysis[] =>
  past
    // Runs of a phone (gotAt, set by the PC; a review made here of one has only `from`) were paid there and say nothing about this device.
    .filter((a) => a.gotAt === undefined && a.method === method && a.provider === provider && a.model === model)
    .filter((a) => Number.isFinite(a.tokens?.in) && Number.isFinite(a.tokens?.out))
    // A paid rating without a final report is a run before stage 2-5 (two calls, not three) or one whose last step failed.
    // Local models keep them: at the standard 16k they always skip the final report, and their duration is still right.
    .filter((a) => a.method !== 'rating' || a.draftReport !== undefined || a.provider === 'ollama' || a.provider === 'lmstudio')
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 5)
