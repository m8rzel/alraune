// „Mit mir geteilt“ auf der Projekte-Seite: Projekte anderer Personen, mit Absender und Stand des Sicherheitscodes.
// Erscheint nur mit eingerichtetem Speicherort/Schlüssel und wenn etwas geteilt wurde.
import { Building2 } from 'lucide-react'
import type { SharedWithMe as SharedItem } from '@shared/api/share'
import { useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { ProjectIcon } from '../ui'
import { SafetyStatus } from './parts'
import { onShareEvent, useShareAct, useSyncReady } from './shareApi'
import { ROLE_LABELS, dateText } from './shareModel'

export function SharedWithMe() {
  const sync = useSyncReady()
  if (!sync.ready) return null
  return <SharedList />
}

function SharedList() {
  const list = useApi('share.withMe', [], onShareEvent)
  const items = list.data ?? []
  if (items.length === 0) return null
  return (
    <div className="@container flex flex-col gap-2.5">
      <span className="text-[13px] font-medium text-muted">Mit mir geteilt</span>
      <div className="flex flex-col rounded-xl border border-line2">
        {items.map((it) => (
          <SharedRow key={it.projectId} it={it} onChanged={list.reload} />
        ))}
      </div>
    </div>
  )
}

function SharedRow({ it, onChanged }: { it: SharedItem; onChanged: () => void }) {
  const s = useStore()
  const call = useShareAct()
  const local = s.projects.find((p) => p.id === it.projectId)
  // share.verify braucht die Konto-Kennung; die steht in der Mitgliederliste des Projekts
  const verifySender = async (x: SharedItem) => {
    const share = await call('share.get', x.projectId)
    const sender = share?.members.find((m) => m.email.toLowerCase() === x.from?.email.toLowerCase())
    if (share && !sender) toast.error('Die Person steht nicht mehr in der Mitgliederliste dieses Projekts.')
    if (sender) await call('share.verify', sender.account, x.from?.safetyCode ?? '')
  }
  return (
    <div className="flex flex-col gap-1.5 border-b border-line-soft px-3 py-2.5 last:border-0 @[520px]:flex-row @[520px]:items-start @[520px]:gap-3">
      <button
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left hover:text-ink"
        onClick={() => (local ? s.openProject(it.projectId) : toast.info('Wird noch abgeglichen – gleich da'))}
        aria-label={`Projekt ${it.name} öffnen`}
      >
        <ProjectIcon id={it.projectId} name={it.name} color={local?.color} size={22} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[14px] font-medium">{it.name}</span>
          <span className="truncate text-[12.5px] text-muted">
            {it.from ? `Von ${it.from.email}` : it.orgId ? 'Aus deiner Organisation' : 'Geteilt'} · {ROLE_LABELS[it.role]} · seit {dateText(it.since)}
          </span>
        </span>
      </button>
      <span className="flex-none pl-[32px] @[520px]:pt-1 @[520px]:pl-0">
        {it.from ? (
          <SafetyStatus code={it.from.safetyCode} verified={it.from.verified} onVerify={() => verifySender(it).then(onChanged)} />
        ) : it.orgId ? (
          <Building2 size={14} className="text-muted" aria-label="Organisation" />
        ) : null}
      </span>
    </div>
  )
}
