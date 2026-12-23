import { describe, expect, it } from 'vitest'
import { permissionCardView, permissionOutcome } from '@shared/permission-card'
import { toolCard } from '../src/main/mcp/tools'

const options = [{ id: 'o1', label: 'Einmal erlauben' }, { id: 'o2', label: 'Immer' }, { id: 'o3', label: 'Ablehnen' }]

describe('permission card', () => {
  it('shows older cards without meta.card from the question', () => {
    expect(permissionCardView({ question: 'Thread will etwas.\n\nHinweis', meta: {} })).toEqual({ title: 'Thread will etwas.', note: 'Hinweis', stored: false })
  })
  it('never shortens the command', () => {
    const command = `echo ${'x'.repeat(2000)} && git push --force`
    expect(toolCard('Bash', { command }, 'Bash', command)).toEqual({ title: 'Befehl ausführen', target: command })
  })
  it('counts the last option and free text as denied', () => {
    const o = (answer: string) => permissionOutcome({ options, status: 'answered', answer })
    expect([o('o1'), o('o2'), o('o3'), o('lieber nicht')]).toEqual(['allowed', 'allowed', 'denied', 'denied'])
    expect(permissionOutcome({ options, status: 'cancelled', answer: null })).toBe('cancelled')
  })
})
