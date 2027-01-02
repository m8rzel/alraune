// Handoffs started where no window can ask (phone, coordinator): if something at the target would be replaced, the question
// becomes a card in the project chat. Until the user answers it nothing is paused and nothing is moved. Only the option
// "Replace anyway" counts as a yes; the start after it checks the target again and asks anew if more changed there.
import type { HandoffChanges } from '@shared/ipc'
import type { Decision } from '@shared/types'
import { handoffQuestion } from '@shared/handoff-question'
import { t } from '@shared/i18n'
import { emitUi } from '../bus'
import { postMessage } from '../coordinator/chat'
import { openDecision } from '../mcp/tools'
import { onDecisionAnswered } from '../services/decisions'
import { HandoffChangesError } from './changes'
import { closeOpenQuestions, startHandoff } from './service'

/** Decision.meta.handoff: survives a restart of the app */
interface Asked {
  deviceId: string
  states: string[]
}

/** Options of openDecision are numbered: Cancel is the first and recommended one. */
const REPLACE = 'o2'
/** The phone shows "Starting" as soon as the call has returned; only an event after that clears it. */
const CLEAR_MS = 1500

const askedOf = (d: Decision) => d.meta?.handoff as Asked | undefined

function clearProgress(projectId: string): void {
  emitUi({ type: 'handoff.progress', projectId, phase: 'idle', percent: 100 })
}

function ask(projectId: string, deviceId: string, changes: HandoffChanges): void {
  const q = handoffQuestion(changes)
  // Names come from the other device: no Markdown out of them
  const list = q.items.map((x) => `- \`${x.name.replace(/[`\r\n]/g, ' ')}\` · ${x.label}`)
  if (q.more) list.push(`- ${q.more}`)
  closeOpenQuestions(projectId)
  openDecision({
    projectId,
    question: q.title,
    explanation: [q.text, list.join('\n'), q.backup && (q.backup.weighty ? `**${q.backup.text}**` : q.backup.text)].filter(Boolean).join('\n\n'),
    options: [t('Cancel'), t('Replace anyway')],
    recommendation: t('Cancel'),
    meta: { handoff: { deviceId, states: changes.states } satisfies Asked }
  })
  setTimeout(() => clearProgress(projectId), CLEAR_MS).unref?.()
}

/** Starts the handoff of a project. 'asked' = nothing has happened yet, the question is in the project chat. */
export async function startOrAsk(projectId: string, deviceId: string, replace?: string[]): Promise<'done' | 'asked'> {
  try {
    await startHandoff(projectId, deviceId, { replace })
    return 'done'
  } catch (err) {
    if (!(err instanceof HandoffChangesError)) throw err
    ask(projectId, deviceId, err.changes)
    return 'asked'
  }
}

async function onAnswer(d: Decision): Promise<void> {
  const asked = askedOf(d)
  if (!asked || d.status !== 'answered') return
  if (d.answer === REPLACE) {
    await startOrAsk(d.projectId, asked.deviceId, asked.states).catch((err: unknown) => {
      clearProgress(d.projectId)
      postMessage({ projectId: d.projectId, role: 'system', kind: 'error', content: t('The handoff didn’t work: {error}', { error: (err as Error).message }) })
    })
    return
  }
  clearProgress(d.projectId)
  // An answer in own words is never a yes, not even one that sounds like it
  if (!d.options.some((o) => o.id === d.answer)) postMessage({ projectId: d.projectId, role: 'system', kind: 'status', content: t('Nothing was moved. Only “Replace anyway” on the card starts the handoff.') })
}

let listening = false
/** Once per app start */
export function listenForHandoffAnswers(): void {
  if (listening) return
  listening = true
  onDecisionAnswered((d) => void onAnswer(d).catch((err) => console.error('[handoff] Answer:', err)))
}
