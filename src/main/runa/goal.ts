// The project's goal from its goal document (Zielbild). Every project has one; as long as nobody has written in it, it only
// contains the template and counts as "no goal".
import type { MemoryDoc } from '@shared/types'
import { LOCALES, t, tFor } from '@shared/i18n'
import { getRepo } from '../context'
import { createMemoryDoc, saveMemoryDoc } from '../services/memory'

const TEMPLATE = 'What should exist in the end, in two or three sentences.'

function goalDoc(projectId: string): MemoryDoc | null {
  return getRepo().listDocs(projectId, false).find((d) => d.kind === 'goal' && d.projectId === projectId) ?? null
}

export function parseGoal(content: string): { goal: string | null; milestones: { done: number; total: number } } {
  const template = LOCALES.map((l) => tFor(l.id, TEMPLATE))
  const milestones = { done: 0, total: 0 }
  const text: string[] = []
  // Only the part before the next section is the goal itself; milestones count everywhere
  let inGoal = true
  for (const raw of content.split('\n')) {
    const line = raw.trim()
    const item = /^[-*]\s*\[([ xX])\]\s*(.*)$/.exec(line)
    if (item) {
      if (/[\p{L}\p{N}]/u.test(item[2])) {
        milestones.total++
        if (item[1] !== ' ') milestones.done++
      }
      continue
    }
    if (/^#{1,6}\s/.test(line)) {
      if (text.some(Boolean)) inGoal = false
    } else if (inGoal && !template.includes(line)) text.push(line)
  }
  return { goal: text.join('\n').trim().replace(/\n{2,}/g, '\n') || null, milestones }
}

export function readGoal(projectId: string): ReturnType<typeof parseGoal> {
  return parseGoal(goalDoc(projectId)?.content ?? '')
}

/** Writes the goal into the goal document; existing milestones and sections stay. */
export function writeGoal(projectId: string, goal: string): void {
  const doc = goalDoc(projectId)
  const heading = `# ${t('Goal', undefined, 'doc')}`
  if (!doc) {
    createMemoryDoc(projectId, t('Goal', undefined, 'doc'), 'goal', `${heading}\n\n${goal.trim()}\n`, 'runa')
    return
  }
  const lines = doc.content.split('\n')
  const first = lines.findIndex((l) => /^#\s/.test(l.trim()))
  const next = lines.findIndex((l, i) => i > first && /^#{1,6}\s/.test(l.trim()))
  const rest = next >= 0 ? `\n${lines.slice(next).join('\n').trimEnd()}\n` : ''
  saveMemoryDoc(doc.id, `${first >= 0 ? lines[first] : heading}\n\n${goal.trim()}\n${rest}`, 'runa')
}
