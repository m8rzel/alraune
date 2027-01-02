// Words of the question before a device handoff replaces something: the same in the window (handoffConfirm.tsx) and on the
// question card (src/main/handoff/question.ts).
import { PRODUCT_NAME } from './brand'
import { t, tn } from './i18n'
import type { HandoffChanges } from './ipc'

const KIND_LABELS = { commits: 'own commits', changed: 'changed', new: 'only there', deleted: 'deleted there' } as const

function size(bytes: number): string {
  return bytes < 1024 ** 3 ? `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

export interface HandoffQuestion {
  title: string
  text: string
  items: { name: string; label: string }[]
  /** "and 3 more" */
  more: string | null
  /** What happens to the replaced files; weighty = they would be gone */
  backup: { text: string; weighty: boolean } | null
}

export function handoffQuestion(c: HandoffChanges): HandoffQuestion {
  if (c.unchecked)
    return {
      title: t('{device} can’t be checked', { device: c.device }),
      text: t('{product} on {device} is an older version. It can’t check whether there are changes there that would be lost. Better update it there first; no backup is made.', { product: PRODUCT_NAME, device: c.device }),
      items: [],
      more: null,
      backup: null
    }
  return {
    title: t('There are changes on {device} that will be replaced', { device: c.device }),
    text: tn(c.total, '{count} change since the last handoff would be lost there:', '{count} changes since the last handoff would be lost there:'),
    items: c.top.map((x) => ({ name: x.name, label: t(KIND_LABELS[x.kind]) })),
    more: c.total > c.top.length ? t('and {count} more', { count: c.total - c.top.length }) : null,
    backup: c.noBackup
      ? { text: t('Not enough space on {device} for a backup ({size}). They would be gone for good.', { device: c.device, size: size(c.neededBytes) }), weighty: true }
      : c.neededBytes > 0
        ? { text: t('A copy stays on {device} until the next time something is replaced.', { device: c.device }), weighty: false }
        : null
  }
}
