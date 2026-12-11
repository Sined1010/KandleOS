// What the model is told: the house rules for every report (figures only from the fact sheet, each with its id) and
// what a good report of each method contains. The method guides follow the skills technical-analysis,
// risk-assessment and performance-comparison of TradingAgents v1.0.2 (src/agents/builtin.generated.ts, Tauric
// Research, Apache-2.0), rewritten and shortened by KandleOS for figures that come from a fact sheet.
import type { ChatMessage } from '../../main/llm.ts'
import type { MethodId } from './coverage.ts'
import { sheetBlock, type FactSheet } from './facts.ts'

const GUIDE: Record<MethodId, string> = {
  technical: [
    'Method: technical analysis of one value from a year of daily bars.',
    'Weigh trend (moving averages and their crossings), momentum (RSI, MACD), volatility (ATR, Bollinger bands) and price levels (52-week high and low) together; no single reading decides.',
    'Explain each reading by what its indicator measures. A crossing is a dated event, not a signal. Read RSI 30/70 together with the trend: in a strong trend it can stay high or low for long.',
    'State the dates levels were reached. Candlestick patterns are weak hints, say so.',
    'End with an outlook that is clearly marked as an inference from these readings, with what would invalidate it.'
  ].join('\n'),
  risk: [
    'Method: risk assessment of one value.',
    'Separate price risk (volatility of the last 20 days against the year, the deepest drawdown with its dates and recovery, one-day VaR and expected shortfall, Sortino, Calmar, beta with its standard error and correlation to the index) from event risk (insider dealings, filings, headlines).',
    'Fit the instrument: crypto and funds have no balance sheet or insiders; do not invent such risks.',
    'Historical figures describe the past window they come from; name the window and never present them as a forecast.',
    'Say what the figures mean for someone holding the value, in plain words, without advice.'
  ].join('\n'),
  compare: [
    'Method: comparison of two to five values on the same dates, windows and measures, so differences lie in the values.',
    'Compare returns over each window, volatility, deepest drawdown and beta to the index; then how strongly their daily returns move together (correlation) and what that means for holding them together.',
    'Name the period of every ranking: a ranking can reverse over another window. The orders (returns, drawdowns, volatility) are given in the notes; copy them, never rank on your own.',
    'Where a figure is missing for one value, say so in place instead of leaving the value out.'
  ].join('\n')
}

export const methodGuide = (method: MethodId): string => GUIDE[method]

const EXAMPLE = { de: 'Der RSI 14 liegt bei 63,2 [5].', en: 'RSI 14 stands at 63.2 [5].' }

/** System rules plus the method's guide, then the fact sheet as the user turn. */
export function writeMessages(sheet: FactSheet): ChatMessage[] {
  const language = sheet.lang === 'de' ? 'German' : 'English'
  const rules = [
    `You write an analysis report in ${language} for ${sheet.symbols.join(', ')}, using only the fact sheet in the next message.`,
    `Every figure you write must come from the fact sheet and be followed right away by its id in square brackets [n], for example: "${EXAMPLE[sheet.lang]}" You may round a figure, but never compute a new one (no differences, sums or ratios of your own) and never use figures from your own knowledge. Dates need no id.`,
    'Where data is missing ("Fehlt"/"Missing" lines), say so where it matters instead of guessing. Missing data is unknown: never read it as "none", "low" or "minimal".',
    'Quote headlines word for word in quotation marks.',
    'Give no buy or sell recommendation, no price target and no advice on positions: this is information, not investment advice.',
    'Write Markdown with short headings and paragraphs, no HTML. Do not add a list of sources; it is added after your text.',
    '',
    methodGuide(sheet.method)
  ].join('\n')
  return [
    { role: 'system', content: rules },
    { role: 'user', content: sheetBlock(sheet) }
  ]
}
