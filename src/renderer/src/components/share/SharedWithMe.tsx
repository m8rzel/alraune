// „Mit mir geteilt“ (eigene Ansicht, Eintrag in der Seitenleiste): Projekte anderer Personen mit Absender und Stand des
// Sicherheitscodes, dazu Organisationen und Projekte, deren Schlüssel noch fehlt („Wartet, bis … bestätigt“).
// Erscheint nur mit eingerichtetem Speicherort/Schlüssel.
import { useState } from 'react'
import { Building2, Clock, FileText, MessageSquare, Shapes } from 'lucide-react'
import type { PieceKind } from '@shared/api/share'
import type { PendingOrg, SharedWithMe as SharedItem } from '@shared/api/share'
import { useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { translatedLabels } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Empty, ProjectIcon, Spinner } from '../ui'
import { SafetyCode, SafetyStatus } from './parts'
import { onShareEvent, useShareAct } from './shareApi'
import { ORG_ROLE_LABELS, ROLE_LABELS, dateText, waitingText } from './shareModel'
import { t } from '@shared/i18n'

export function SharedWithMeList() {
  const list = useApi('share.withMe', [], onShareEvent)
  const pending = useApi('share.waiting', [], onShareEvent)
  const orgList = useApi('org.list', [], onShareEvent)
  const orgName = (id: string | null) => (id ? orgList.data?.find((o) => o.id === id && !o.locked)?.name ?? null : null)
  const items = list.data ?? []
  const orgs = pending.data ?? []
  if (list.data === undefined && !list.error) return <Spinner />
  if (list.error && !list.data) return <span className="text-[13.5px] text-text2">{list.error}</span>
  if (items.length === 0 && orgs.length === 0)
    return (
      <Empty title={t('Nothing shared with you yet')}>
        {t('When someone shares a project, an artifact, a doc or a chat with you or adds you to an organization, it shows up here.')}
      </Empty>
    )
  return (
    <div className="@container flex flex-col rounded-xl border border-line2">
      {orgs.map((o) => (
        <PendingOrgRow key={o.orgId} o={o} />
      ))}
      {items.map((it) => (
        <SharedRow key={it.projectId} it={it} orgName={orgName(it.orgId)} onChanged={list.reload} />
      ))}
    </div>
  )
}

const PIECE_LABEL: Record<PieceKind, string> = translatedLabels({ artifact: 'Artifact', doc: 'Doc', thread: 'Chat' })

const rowCls = 'flex flex-col gap-1.5 border-b border-line-soft px-3 py-2.5 last:border-0 @[520px]:flex-row @[520px]:items-start @[520px]:gap-3'

function WaitingLine({ text }: { text: string }) {
  return (
    <span className="flex items-center gap-1 text-[12px] text-warn">
      <Clock size={13} className="flex-none" /> {text}
    </span>
  )
}

/** Organisation beigetreten, Schlüssel fehlt noch: Name ist bis dahin verschlossen */
function PendingOrgRow({ o }: { o: PendingOrg }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={rowCls}>
      <span className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className="flex h-[22px] w-[22px] flex-none items-center justify-center rounded-md bg-raised text-muted">
          <Building2 size={14} />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[14px] font-medium">{t('Organization')}</span>
          <span className="truncate text-[12.5px] text-muted">{t('Joined · {role} · name and projects appear after approval', { role: ORG_ROLE_LABELS[o.role] })}</span>
        </span>
      </span>
      <span className="flex min-w-0 flex-none flex-col items-start gap-1.5 pl-[32px] @[520px]:max-w-[300px] @[520px]:pt-1 @[520px]:pl-0">
        <WaitingLine text={waitingText(o.waiting)} />
        {o.waiting.safetyCode && (
          <>
            <button className="text-[12px] text-text2 hover:text-ink hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? t('Hide code') : t('Show code to compare')}
            </button>
            {open && (
              <span className="flex flex-col gap-2 rounded-lg border border-line2 bg-raised p-2.5">
                <span className="text-[12.5px] text-text2">
                  {o.waiting.by
                    ? t('Read this code to {who}, e.g. on the phone. If it matches for both of you, they confirm it on their device.', { who: o.waiting.by })
                    : t('Read this code to the person, e.g. on the phone. If it matches for both of you, they confirm it on their device.')}
                </span>
                <SafetyCode code={o.waiting.safetyCode} />
              </span>
            )}
          </>
        )}
      </span>
    </div>
  )
}

function SharedRow({ it, orgName, onChanged }: { it: SharedItem; orgName: string | null; onChanged: () => void }) {
  const s = useStore()
  const call = useShareAct()
  const local = s.projects.find((p) => p.id === it.projectId)
  // Einzeln geteiltes Stück: öffnet das Stück selbst (Artefakt, Doc, Chat), nicht ein Projekt
  const piece = it.piece ? s.pieces.find((x) => x.projectId === it.projectId) : null
  // share.verify braucht die Konto-Kennung; die steht in der Mitgliederliste des Projekts
  const verifySender = async (x: SharedItem) => {
    const share = await call('share.get', x.projectId)
    const sender = share?.members.find((m) => m.email.toLowerCase() === x.from?.email.toLowerCase())
    if (share && !sender) toast.error(t('This person is no longer on the member list of this project.'))
    if (sender) await call('share.verify', sender.account, x.from?.safetyCode ?? '')
  }
  return (
    <div className={rowCls}>
      <button
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left hover:text-ink"
        onClick={() => (piece ? s.openPiece(piece) : local && !it.piece ? s.openProject(it.projectId) : toast.info(t('Still syncing – almost there')))}
        aria-label={t('Open {kind} {name}', { kind: it.piece ? PIECE_LABEL[it.piece.kind] : t('project'), name: it.name })}
      >
        {it.piece ? (
          <span className="flex h-[22px] w-[22px] flex-none items-center justify-center rounded-md bg-raised text-muted">
            {it.piece.kind === 'thread' ? <MessageSquare size={13} /> : it.piece.kind === 'doc' ? <FileText size={13} /> : <Shapes size={13} />}
          </span>
        ) : (
          <ProjectIcon id={it.projectId} name={it.name} color={local?.color} size={22} />
        )}
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[14px] font-medium">{it.name}</span>
          <span className="truncate text-[12.5px] text-muted">
            {[it.piece ? PIECE_LABEL[it.piece.kind] : null, orgName ? t('Organization “{name}”', { name: orgName }) : null, it.from?.email ? (orgName ? t('from {email}', { email: it.from.email }) : t('From {email}', { email: it.from.email })) : it.orgId ? (orgName ? null : t('From your organization')) : t('Shared'), ROLE_LABELS[it.role], t('since {date}', { date: dateText(it.since) })]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
      </button>
      {/* Breite begrenzt: aufgeklappter Sicherheitscode bricht um, statt den Projektnamen wegzudrücken */}
      <span className="flex min-w-0 flex-none flex-col items-start gap-1.5 pl-[32px] @[520px]:max-w-[340px] @[520px]:pt-1 @[520px]:pl-0">
        {it.waiting && <WaitingLine text={waitingText(it.waiting)} />}
        {it.from?.email ? (
          <SafetyStatus code={it.from.safetyCode} verified={it.from.verified} onVerify={() => verifySender(it).then(onChanged)} />
        ) : it.orgId ? (
          <Building2 size={14} className="text-muted" aria-label={t('Organization')} />
        ) : null}
      </span>
    </div>
  )
}
