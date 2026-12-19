import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang, setLang, t } from '../i18n.ts'
import { addFact, newSheet } from './facts.ts'
import { addTermNotes, TERMS } from './terms.ts'

const sheetWith = (labels: string[]) => {
  const s = newSheet('rating', ['X'], 0, getLang())
  for (const label of labels) addFact(s, { label, value: 1, unit: 'ratio', source: 'KandleOS', date: '2026-12-18' })
  return s
}

test('a term on the sheet gets exactly one fixed explanation; a term not on it gets none', () => {
  const s = sheetWith(['Sortino'])
  addTermNotes(s)
  assert.equal(s.notes.filter((n) => n.startsWith('Sortino')).length, 1)
  assert.equal(s.notes.filter((n) => n.startsWith('Calmar') || n.startsWith('Piotroski')).length, 0)
})

test('a second call adds nothing twice', () => {
  const s = sheetWith(['Sortino', t('Piotroski F-Score')])
  addTermNotes(s)
  addTermNotes(s)
  assert.equal(s.notes.length, 2)
})

test('each of the nine terms has an explanation without digits, in German and English, found by its labels', () => {
  const before = getLang()
  try {
    for (const lang of ['de', 'en'] as const) {
      setLang(lang)
      assert.equal(TERMS.length, 9)
      for (const term of TERMS) {
        const s = sheetWith(term.labels.map((l) => t(l)))
        addTermNotes(s)
        assert.equal(s.notes.length, 1, `${lang} ${term.labels[0]}`)
        assert.doesNotMatch(s.notes[0], /\d/, s.notes[0])
      }
    }
  } finally {
    setLang(before)
  }
})

test('all three Altman variants share one explanation', () => {
  const s = sheetWith([t('Altman Z-Score (ohne Börsenwert)')])
  addTermNotes(s)
  assert.equal(s.notes.length, 1)
  assert.match(s.notes[0], /^Altman/)
})
