// Author of other people's messages in shared projects: initials avatar and name above the message, plus the
// signature verification result. Your own messages stay unchanged.
import { createContext, useContext, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { AlertTriangle, BadgeCheck } from 'lucide-react'
import type { MessageAuthors } from '@shared/api/sync'
import type { Message } from '@shared/types'
import { useApi } from '../lib/api'
import { cx } from '../lib/format'
import { AUTHOR_PALETTE, authorView, VERDICT_LABEL } from '../lib/messageAuthor'

const Ctx = createContext<MessageAuthors | null>(null)

/** Load once per project (not per message); again on new messages, sync and sharing changes */
export function MessageAuthorsProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const st = useApi(
    'sync.messageAuthors',
    [projectId],
    (e) =>
      e.type === 'sync.updated' ||
      e.type === 'share.updated' ||
      ((e.type === 'message.created' || e.type === 'project.updated' || e.type === 'thread.updated') && e.projectId === projectId)
  )
  return <Ctx.Provider value={st.data ?? null}>{children}</Ctx.Provider>
}

export function MessageAuthorLine({ m, align }: { m: Message; align: 'start' | 'end' }) {
  const authors = useContext(Ctx)
  const view = authorView(m.meta, authors?.me, authors?.verdicts[m.id], authors?.emails)
  if (!view) return null
  const tone = AUTHOR_PALETTE[view.tone]
  return (
    <div className={cx('flex max-w-[520px] items-center gap-2 read-[13px]', align === 'end' ? 'flex-row-reverse' : '')} title={view.email ?? undefined}>
      <span
        aria-hidden
        className="flex h-6 w-6 flex-none items-center justify-center rounded-full read-[11px] font-semibold"
        style={{ background: tone.bg, color: tone.fg }}
      >
        {view.initials}
      </span>
      <span className="truncate font-medium text-ink2">{view.name}</span>
      {view.verdict === 'verified' ? (
        <span className="flex flex-none text-muted" title={VERDICT_LABEL.verified} aria-label={VERDICT_LABEL.verified}>
          <BadgeCheck size={14} />
        </span>
      ) : null}
      {view.mismatch === 'self' ? (
        <span className="flex flex-none items-center gap-1 rounded-md bg-warn-bg px-1.5 py-px read-[12px] leading-[1.35] text-warn" title={t('The message claims to be yours but doesn’t carry your signature')}>
          <AlertTriangle size={12} /> {t('Not from you')}
        </span>
      ) : view.mismatch === 'email' ? (
        <span className="flex flex-none items-center gap-1 rounded-md bg-warn-bg px-1.5 py-px read-[12px] leading-[1.35] text-warn" title={t('The message names a different address than the member list')}>
          <AlertTriangle size={12} /> {t('Address doesn’t match')}
        </span>
      ) : view.verdict === 'invalid' ? (
        <span className="flex flex-none items-center gap-1 rounded-md bg-warn-bg px-1.5 py-px read-[12px] leading-[1.35] text-warn" title={t('The signature doesn’t match the content or this person’s key')}>
          <AlertTriangle size={12} /> {VERDICT_LABEL.invalid}
        </span>
      ) : view.verdict === 'unverifiable' ? (
        <span className="flex-none read-[12px] leading-[1.35] text-muted" title={t('No signature, or this person’s key is unknown')}>
          {t('not verified')}
        </span>
      ) : null}
    </div>
  )
}
