// Share dialog, top: the status (shared with whom, or not shared), below it small, what stays on this computer (files).
// From a thread or artifact additionally "Share as a copy": a link with only this thread, which the other person
// can read or import as their own, independent project (link-import.ts).
import { useState } from 'react'
import { Building2, Copy, Info, Lock, Users } from 'lucide-react'
import type { OrgDetail, ProjectShare } from '@shared/api/share'
import { PRODUCT_NAME } from '@shared/brand'
import { useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Select } from '../controls'
import { Button, Spinner } from '../ui'
import { useShareAct } from './shareApi'
import { EXPIRY_OPTIONS, SHARED_OMITTED, expiryDays, localFilesText, otherPeopleCount, projectTeam, shareStatus, type ExpiryChoice } from './shareModel'
import { t, tn } from '@shared/i18n'

const expiryOptions = () => EXPIRY_OPTIONS.map((o) => ({ value: o.value, label: o.value === 'none' ? o.label : tn(o.days ?? 0, 'Expires after 1 day', 'Expires after {count} days') }))

/**
 * Header of the dialog: first the status ("Shared with organization …" or "Not shared"), below it small,
 * what is not included. The file hint is side info and must not look like "not shared".
 */
export function ScopeNote({ share, org, fromThread, piece = null }: { share: ProjectShare; org: OrgDetail | null; fromThread: boolean; piece?: string | null }) {
  const files = useApi('share.localFiles', [share.projectId], (e) => e.type === 'project.updated')
  const notice = localFilesText(files.data)
  const team = projectTeam(org, share.projectId)
  const me = share.members.find((m) => m.self)?.account
  const status = shareStatus(share.scope, {
    others: share.members.filter((m) => !m.self).length,
    orgName: org?.name,
    teamName: team?.name,
    // Count only others (even if you're not in the team yourself), add you once – shareStatus subtracts you again
    audience: org ? otherPeopleCount(team ? team.members : org.members, me) + 1 : null
  })
  const Icon = status.shared ? (share.scope === 'org' ? Building2 : Users) : Lock
  return (
    <div className="flex flex-col gap-2.5">
      <div className={cx('flex items-start gap-3 rounded-xl border px-3.5 py-3', status.shared ? 'border-line2 bg-raised' : 'border-line-soft')} role="status">
        <span className={cx('mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-full', status.shared ? 'bg-ok-bg text-ok' : 'bg-hover text-muted')}>
          <Icon size={15} strokeWidth={1.8} />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[14px] font-medium text-ink">{status.title}</span>
          <span className="text-[12.5px] leading-relaxed text-text2">
            {piece
              ? status.shared
                ? t('They only see {piece} – nothing else of yours.', { piece })
                : t('Only {piece} is shared – with its own key, nothing else.', { piece })
              : status.detail}
            {piece
              ? ''
              : fromThread
                ? status.shared
                  ? ` ${t('Not just this thread.')}`
                  : ` ${t('Sharing opens up the whole project with all threads, not just this thread.')}`
                : ''}
          </span>
        </div>
      </div>
      <span className="flex items-start gap-2 text-[12px] leading-relaxed text-muted">
        <Info size={13} className="mt-0.5 flex-none" />
        <span>
          {notice ? `${notice} ` : ''}
          {t(SHARED_OMITTED)}
        </span>
      </span>
    </div>
  )
}

/** Share only this thread as a read link (snapshot of only this thread) */
export function ThreadCopy({ projectId, threadId, onCreated }: { projectId: string; threadId: string; onCreated: () => void }) {
  const call = useShareAct()
  const [expiry, setExpiry] = useState<ExpiryChoice>('7')
  const [busy, setBusy] = useState(false)
  const files = useApi('share.localFiles', [projectId, threadId], (e) => e.type === 'project.updated')
  const notice = localFilesText(files.data, 'link')
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line2 p-3.5">
      <h3 className="m-0 text-[13px] font-medium text-muted">{t('Share as a copy')}</h3>
      <span className="text-[12.5px] leading-relaxed text-muted">
        {t(
          'A link with only this thread – the project’s other threads are not included. It shows the current state; anyone with the address can read it in a browser without an account or take it over in {product} as their own project (“Shared with me” → “Import from link”). The copy is then independent of the original.',
          { product: PRODUCT_NAME }
        )}
      </span>
      {notice && <span className="text-[12.5px] leading-relaxed text-text2">{notice}</span>}
      <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
        <Select label={t('Link expiry')} value={expiry} onChange={setExpiry} options={expiryOptions()} className="@[480px]:max-w-[240px]" />
        <Button
          disabled={busy}
          className="self-start @[480px]:self-auto"
          onClick={async () => {
            setBusy(true)
            const r = await call('share.linkCreate', projectId, expiryDays(expiry), threadId)
            setBusy(false)
            if (!r) return
            if (r.url) void navigator.clipboard.writeText(r.url).then(() => toast.success(t('Link with only this thread created and copied')))
            onCreated()
          }}
        >
          {busy ? <Spinner /> : <Copy size={14} />} {t('Link with only this thread')}
        </Button>
      </div>
    </div>
  )
}
