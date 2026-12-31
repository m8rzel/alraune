import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { decisionAsk, fullQuestion, isWeighty, noticeQuestion, plainBlock, sameAnswer, shortQuestion } from '@shared/decision-card'
import type { Decision } from '@shared/types'
import { getRepo, initContext } from '../src/main/context'
import { cardView } from '../src/main/buddy/cards'
import { buildDigest } from '../src/main/coordinator/auto-reply'
import { coordinatorRole } from '../src/main/coordinator/prompt'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { DECISION_CARD_RULES, decisionCardIssues, runDecisionRequest } from '../src/main/mcp/decision-tool'
import { openDecision } from '../src/main/mcp/tools'
import { answerDecision } from '../src/main/services/decisions'

// Through a variable: the type check of the tests runs without JSX
const component = '../src/renderer/src/components/DecisionCard'
const { DecisionCard } = (await import(component)) as { DecisionCard: FunctionComponent<{ decision: Decision; compact?: boolean }> }

let projectId: string
let threadId: string
beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-ask-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp/demo' }).id
  threadId = getRepo().createThread({ projectId, title: 'Sprints', harness: 'claude-code' }).id
})

const parts = {
  question: 'Darf ich die zwei Beispiel-Sprints verlängern?',
  explanation: 'Geändert werden **nur die Daten** dieser Sprints:\n\n1. Sprint 1 bis 28. Februar\n2. Sprint 2 bis 14. März',
  background: 'Der [Testfall](https://example.com/t) braucht einen laufenden Sprint.',
  options: ['Ja, verlängern', 'Nein']
}
const open = (over: Partial<Parameters<typeof openDecision>[0]> = {}) => openDecision({ projectId, threadId, ...parts, ...over })
const single = (over: Partial<Parameters<typeof openDecision>[0]> = {}) => open({ explanation: undefined, background: undefined, ...over })
const html = (d: Decision, compact = false) => renderToStaticMarkup(createElement(DecisionCard, { decision: d, compact }))
const decisions = () => getRepo().listThreadDecisions(threadId)

describe('storing a question card', () => {
  it('keeps the parts and the whole text in plain words for the phone and older versions', () => {
    const d = open()
    expect(decisionAsk(d)).toEqual({ question: parts.question, explanation: parts.explanation, background: parts.background })
    expect(d.question).toBe(
      'Darf ich die zwei Beispiel-Sprints verlängern?\n\nGeändert werden nur die Daten dieser Sprints:\n\n1. Sprint 1 bis 28. Februar\n2. Sprint 2 bis 14. März\n\nDer Testfall (https://example.com/t) braucht einen laufenden Sprint.'
    )
    // The chat shows a message text of its own only when it differs from the card
    expect(getRepo().listMessages(projectId, threadId).find((m) => m.kind === 'decision_card')!.content).toBe(d.question)
    expect(shortQuestion(d)).toBe(parts.question)
  })

  it('leaves a single text as it is', () => {
    const d = single({ question: 'Erst **das** hier.\n\nUnd dann?' })
    expect(decisionAsk(d)).toBeNull()
    expect(d.question).toBe('Erst **das** hier.\n\nUnd dann?')
  })

  it('a recommendation that is an answer only marks it, any other one is kept as text', () => {
    const same = open({ recommendation: 'ja, verlängern.' })
    expect(same.recommendation).toBeNull()
    expect(same.options.map((o) => !!o.recommended)).toEqual([true, false])
    expect(same.question).not.toContain('Empfehlung')
    const other = open({ recommendation: 'Lieber verlängern, sonst bricht der Test' })
    expect(other.recommendation).toBeNull()
    expect(decisionAsk(other)!.explanation).toContain('Empfehlung: Lieber verlängern, sonst bricht der Test')
    expect(single({ recommendation: 'Lieber verlängern' }).question).toBe(`${parts.question}\n\nEmpfehlung: Lieber verlängern`)
  })

  it('list items, numbers and paragraphs survive as plain text', () => {
    expect(fullQuestion({ question: '**Los?**', explanation: 'So:\n- `a`\n- b' })).toBe('Los?\n\nSo:\n• a\n• b')
    expect(plainBlock('## Titel\n**fett**, *schräg*, __auch__ und `code`')).toBe('Titel\nfett, schräg, auch und code')
    expect(plainBlock('`2**10` oder `2**12`, `__tests__`, `*.log`,`*.tmp`, **`a_b`**')).toBe('2**10 oder 2**12, __tests__, *.log,*.tmp, a_b')
    expect(sameAnswer('„Ja“', 'ja.')).toBe(true)
    expect(sameAnswer('', '')).toBe(false)
  })
})

describe('plain text never swallows anything', () => {
  it.each(['[Ja](dann werden alle Daten verschoben)', '~~nur Testdaten~~ alle Daten', 'Alle *.log und *.tmp Dateien', '2 * 3 * 4', 'mein_alter_name', 'Mit [Titel](https://a.de "dann ohne Rückfrage")'])('%s', (text) => {
    expect(plainBlock(text)).toBe(text)
    const d = open({ explanation: text, background: undefined })
    expect(d.question).toContain(text)
    expect(cardView(d, () => ({ verdict: 'ask' }) as never)).toSatisfy((v: { readOnly: boolean; text: string }) => v.readOnly || v.text === text)
  })
})

describe('showing a question card', () => {
  it('question bold, explanation as Markdown, background folded away', () => {
    const h = html(open())
    expect(h).toMatch(/font-semibold[^>]*>Darf ich die zwei/)
    expect(h).toContain('<strong>nur die Daten</strong>')
    expect(h).toContain('<ol>')
    expect(h).toContain('Mehr')
    expect(h).not.toContain('laufenden Sprint')
  })

  it('background about costs or loss is never folded away', () => {
    for (const background of ['Dabei werden alte Einträge gelöscht.', 'Das kostet 20 € im Monat.', 'This cannot be undone.', 'Danach sind alle Daten weg.', 'Nicht gespeicherte Änderungen werden verworfen.', 'Die Seite ist dann öffentlich.']) {
      expect(isWeighty(background)).toBe(true)
      const h = html(open({ background }))
      expect(h).toContain(background)
      expect(h).not.toContain('Mehr')
    }
  })

  it('a single text stays in normal type, bold only where it was marked', () => {
    const h = html(single({ question: 'Viel Text, **das zählt**, noch mehr Text?' }))
    expect(h).toContain('<strong>das zählt</strong>')
    expect(h).toMatch(/<p>Viel Text/)
    // font-semibold is only on the letters A, B
    expect(h.match(/font-semibold|font-medium/g)).toHaveLength(2)
  })

  it('older cards: the recommendation line goes away only if it repeats an answer', () => {
    const d = single()
    expect(html({ ...d, recommendation: 'Ja, verlängern' }).match(/Ja, verlängern/g)).toHaveLength(1)
    expect(html({ ...d, recommendation: 'Sonst bricht der Test' })).toContain('Sonst bricht der Test')
  })

  it('the thread list shows question and explanation above the answers', () => {
    const h = html(open(), true)
    expect(h).toContain(parts.question)
    expect(h).toContain('Sprint 2 bis 14. März')
  })
})

describe('decision_request', () => {
  const answered = async (p: Promise<string>, option = 0) => {
    await new Promise((r) => setTimeout(r, 0))
    const d = decisions().find((x) => x.status === 'open')!
    answerDecision(d.id, d.options[option].id)
    return p
  }
  const long = { question: 'Das ist ein langer Satz mit allem auf einmal. '.repeat(8), options: ['Ja', 'Nein'] }

  it('too long: one hint before the card appears, then the card is shown as it is', async () => {
    await expect(runDecisionRequest({ projectId, threadId }, long)).rejects.toThrow(/NOT shown[\s\S]*explanation/)
    expect(decisions()).toHaveLength(0)
    expect(await answered(runDecisionRequest({ projectId, threadId }, long))).toBe("User's answer: Ja")
    expect(decisions()[0].question).toBe(long.question)
    // The next long card gets its own hint
    await expect(runDecisionRequest({ projectId, threadId }, long)).rejects.toThrow('NOT shown')
  })

  it('short cards go through, steps do not count as explanation', () => {
    expect(decisionCardIssues(parts)).toEqual([])
    expect(decisionCardIssues({ question: 'Welche Datenbank?', options: ['SQLite', 'Postgres'] })).toEqual([])
    const steps = Array.from({ length: 5 }, (_, i) => `${i + 1}. ${'Öffne das Fenster und wähle die Datei aus. '.repeat(2)}`).join('\n')
    expect(decisionCardIssues({ question: 'Ist die Datei hochgeladen?', explanation: steps, options: ['Ja'] })).toEqual([])
    expect(decisionCardIssues({ question: 'Hochgeladen? Und Sprints ändern?', options: ['Ja'] })[0]).toContain('separate cards')
  })

  it('the coordinator has the same fields and hint', async () => {
    const def = coordinatorToolDefs(projectId, () => undefined).find((x) => x.name === 'decision_request')!
    expect(Object.keys(def.inputSchema)).toEqual(['question', 'explanation', 'background', 'options', 'recommendation'])
    const r = (await def.handler(long as never, {})) as { isError?: boolean }
    expect(r.isError).toBe(true)
    expect(getRepo().listDecisions(projectId)).toHaveLength(0)
    expect(def.description).toContain(DECISION_CARD_RULES)
    expect(coordinatorRole()).toContain(DECISION_CARD_RULES)
  })
})

describe('other places', () => {
  const check = () => ({ verdict: 'ask' }) as never

  it('desk buddy: question and explanation apart; whatever does not fit is only shown', () => {
    const d = open({ explanation: 'Nur die Daten ändern sich.', background: undefined })
    expect(cardView(d, check)).toMatchObject({ title: parts.question, text: 'Nur die Daten ändern sich.', readOnly: false })
    expect(cardView(open({ background: 'Hintergrund ohne Belang. '.repeat(20) }), check).readOnly).toBe(true)
    expect(cardView(open({ explanation: 'Danach wird alles gelöscht.', background: undefined }), check).readOnly).toBe(true)
  })

  it('notification: question first, background only about costs or loss', () => {
    expect(noticeQuestion(open({ explanation: '**Nur** die Daten.' }))).toBe(`${parts.question}\nNur die Daten.`)
    expect(noticeQuestion(open({ explanation: 'Kurz.', background: 'Das kostet 5 €.' }))).toBe(`${parts.question}\nDas kostet 5 €.\nKurz.`)
    expect(noticeQuestion(single({ question: 'Alles **so**?' }))).toBe('Alles so?')
  })

  it('grouped update in the chat names only the question', async () => {
    const other = getRepo().createThread({ projectId, title: 'Logo', harness: 'claude-code' })
    getRepo().updateThread(other.id, { status: 'done' })
    open()
    const r = await buildDigest(projectId, [{ kind: 'finished', threadId: other.id, title: 'Logo', text: 'Fertig.', origin: 'user' } as never], { intro: 'Neu.', updates: new Map(), recommendation: '' }, new Date().toISOString())
    expect(r!.content).toContain(`Sprints: ${parts.question}`)
    expect(r!.content).not.toContain('28. Februar')
  })
})
