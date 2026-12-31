// Question cards on the phone: same split as on the desktop, older Macs keep working.
import { describe, expect, it } from 'vitest'
import type { Decision } from '../mobile/src/api/contract'
import { advice, decisionAsk, noticeQuestion, plainBlock, recommendedOption, shortQuestion } from '../mobile/src/lib/decisionCard'

const card = (d: Partial<Decision>): Decision => ({
  id: 'd',
  projectId: 'p',
  threadId: null,
  kind: 'choice',
  question: 'Whole **text**',
  options: [
    { id: 'o1', label: 'Yes' },
    { id: 'o2', label: 'No' }
  ],
  recommendation: null,
  status: 'open',
  answer: null,
  createdAt: '',
  ...d
})

describe('text of a card', () => {
  it('has no parts on an older Mac', () => {
    expect(decisionAsk(card({}))).toBeNull()
    expect(decisionAsk(card({ meta: null }))).toBeNull()
    expect(decisionAsk(card({ meta: { ask: { question: 3 } } }))).toBeNull()
    expect(shortQuestion(card({}))).toBe('Whole text')
  })

  it('shows the question alone where there is little room', () => {
    const d = card({ meta: { ask: { question: 'Go `live`?', explanation: 'Everyone sees it.', background: 'Built today.' } } })
    expect(shortQuestion(d)).toBe('Go live?')
    expect(noticeQuestion(d)).toBe('Go live?\nEveryone sees it.')
  })

  it('keeps what only looks like Markdown in the question', () => {
    expect(plainBlock('Delete `*.log` and **all** [logs](https://x.y)?')).toBe('Delete *.log and all logs (https://x.y)?')
  })

  it('leaves the command of an approval as it is', () => {
    const question = 'Run `rm -rf build/*.o lib/*.o`?'
    const d = card({ kind: 'permission', question })
    expect(shortQuestion(d)).toBe(question)
    expect(noticeQuestion(d)).toBe(question)
  })

  it('names costs and loss in the notification', () => {
    const d = card({ meta: { ask: { question: 'Go live?', explanation: 'Everyone sees it.', background: 'It costs 5 € a month.' } } })
    expect(noticeQuestion(d)).toBe('Go live?\nIt costs 5 € a month.\nEveryone sees it.')
  })
})

describe('recommendation', () => {
  it('finds the answer by id, by text and at the option', () => {
    expect(recommendedOption(card({ recommendation: 'o2' }))).toBe('o2')
    expect(recommendedOption(card({ recommendation: '„No“' }))).toBe('o2')
    expect(recommendedOption(card({ options: [{ id: 'o1', label: 'Yes', recommended: true }] }))).toBe('o1')
    expect(recommendedOption(card({ recommendation: 'Better wait a day' }))).toBeNull()
  })

  it('shows words only if they are not one of the answers', () => {
    expect(advice(card({ recommendation: 'o2' }))).toBeNull()
    expect(advice(card({ recommendation: 'no' }))).toBeNull()
    expect(advice(card({ recommendation: 'Better wait a day' }))).toBe('Better wait a day')
  })
})

it('keeps every character of file names and code in the short form too', () => {
  const d = card({ meta: { ask: { question: 'Delete `*.log`, `__init__.py` and **[old](https://x.y/z)** files?' } } })
  expect(shortQuestion(d)).toBe('Delete *.log, __init__.py and old files?')
  expect(noticeQuestion(d)).toBe('Delete *.log, __init__.py and old files?')
  expect(shortQuestion(card({ question: 'Delete *.log and *.tmp?' }))).toBe('Delete *.log and *.tmp?')
})
