// Teilen-Dialog, oben: der Stand (geteilt mit wem oder nicht geteilt), darunter klein, was auf diesem Rechner bleibt (Dateien).
// Aus einem Thread oder Artefakt heraus zusätzlich „Als Kopie teilen“: Link nur mit diesem Thread, den die andere Person
// lesen oder als eigenes, unabhängiges Projekt übernehmen kann (link-import.ts).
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

const expiryOptions = EXPIRY_OPTIONS.map((o) => ({ value: o.value, label: o.value === 'none' ? o.label : `Läuft nach ${o.days === 1 ? 'einem Tag' : `${o.days} Tagen`} ab` }))

/**
 * Kopf des Dialogs: zuerst der Stand („Geteilt mit Organisation …“ oder „Nicht geteilt“), darunter klein,
 * was nicht mitgeht. Der Datei-Hinweis ist Nebeninfo und darf nicht wie „nicht geteilt“ wirken.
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
    // Nur andere zählen (auch wenn du selbst nicht im Team bist), dich einmal dazu – shareStatus zieht dich wieder ab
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
                ? `Sie sehen nur ${piece} – nichts sonst von dir.`
                : `Geteilt wird nur ${piece} – mit eigenem Schlüssel, nichts sonst.`
              : status.detail}
            {piece
              ? ''
              : fromThread
                ? status.shared
                  ? ' Nicht nur dieser Thread.'
                  : ' Teilen gibt das ganze Projekt mit allen Threads frei, nicht nur diesen Thread.'
                : ''}
          </span>
        </div>
      </div>
      <span className="flex items-start gap-2 text-[12px] leading-relaxed text-muted">
        <Info size={13} className="mt-0.5 flex-none" />
        <span>
          {notice ? `${notice} ` : ''}
          {SHARED_OMITTED}
        </span>
      </span>
    </div>
  )
}

/** Nur diesen Thread als Lese-Link teilen (Momentaufnahme nur dieses Threads) */
export function ThreadCopy({ projectId, threadId, onCreated }: { projectId: string; threadId: string; onCreated: () => void }) {
  const call = useShareAct()
  const [expiry, setExpiry] = useState<ExpiryChoice>('7')
  const [busy, setBusy] = useState(false)
  const files = useApi('share.localFiles', [projectId, threadId], (e) => e.type === 'project.updated')
  const notice = localFilesText(files.data, 'link')
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line2 p-3.5">
      <h3 className="m-0 text-[13px] font-medium text-muted">Als Kopie teilen</h3>
      <span className="text-[12.5px] leading-relaxed text-muted">
        Ein Link nur mit diesem Thread – die anderen Threads des Projekts sind nicht dabei. Er zeigt den Stand von jetzt; wer die Adresse hat, kann ihn ohne Konto im Browser
        lesen oder in {PRODUCT_NAME} als eigenes Projekt übernehmen („Mit mir geteilt“ → „Aus Link übernehmen“). Die Kopie ist danach unabhängig vom Original.
      </span>
      {notice && <span className="text-[12.5px] leading-relaxed text-text2">{notice}</span>}
      <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
        <Select label="Ablauf des Links" value={expiry} onChange={setExpiry} options={expiryOptions} className="@[480px]:max-w-[240px]" />
        <Button
          disabled={busy}
          className="self-start @[480px]:self-auto"
          onClick={async () => {
            setBusy(true)
            const r = await call('share.linkCreate', projectId, expiryDays(expiry), threadId)
            setBusy(false)
            if (!r) return
            if (r.url) void navigator.clipboard.writeText(r.url).then(() => toast.success('Link nur mit diesem Thread angelegt und kopiert'))
            onCreated()
          }}
        >
          {busy ? <Spinner /> : <Copy size={14} />} Link nur mit diesem Thread
        </Button>
      </div>
    </div>
  )
}
