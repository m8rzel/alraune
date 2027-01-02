// Question before a device handoff replaces something on the target device (src/main/handoff/changes.ts).
import { handoffQuestion } from '@shared/handoff-question'
import { t } from '@shared/i18n'
import type { HandoffChanges, ReplaceOptions } from '@shared/ipc'
import { friendlyError } from '../lib/api'
import { toast } from '../lib/toast'
import { confirmDialog } from './controls'

function confirmReplace(c: HandoffChanges): Promise<boolean> {
  const q = handoffQuestion(c)
  const opts = { confirmLabel: t('Replace anyway'), danger: true, cancelFirst: true, title: q.title }
  if (!q.items.length) return confirmDialog(q.text, opts)
  return confirmDialog(
    <div className="flex flex-col gap-3" data-testid="handoff-changes">
      <span>{q.text}</span>
      <ul className="m-0 flex list-none flex-col gap-1 rounded-xl border border-line px-3 py-2.5 text-[13px]">
        {q.items.map((x) => (
          <li key={`${x.label}:${x.name}`} className="flex gap-3">
            <span className="min-w-0 flex-1 break-all font-mono text-[12.5px]">{x.name}</span>
            <span className="flex-none text-muted">{x.label}</span>
          </li>
        ))}
        {q.more && <li className="text-xs text-faint">{q.more}</li>}
      </ul>
      {q.backup && (q.backup.weighty ? <b className="font-medium">{q.backup.text}</b> : <span className="text-[13px] text-muted">{q.backup.text}</span>)}
    </div>,
    opts
  )
}

/** Starts a handoff and asks if something would be lost. true = started, false = canceled or failed (then with a toast). */
export async function startWithConfirm(start: (opts: ReplaceOptions) => Promise<HandoffChanges | null>, ownProgress = false): Promise<boolean> {
  // Reading a large project takes a moment, and buttons outside the dialog show nothing meanwhile
  const hint = ownProgress ? undefined : setTimeout(() => toast.info(t('Checking the target device')), 1500)
  try {
    let replace: string[] | undefined
    for (;;) {
      const changes = await start({ ask: true, replace })
      clearTimeout(hint)
      if (!changes) return true
      if (!(await confirmReplace(changes))) return false
      replace = changes.states
    }
  } catch (err) {
    toast.error(friendlyError(err))
    return false
  } finally {
    clearTimeout(hint)
  }
}
