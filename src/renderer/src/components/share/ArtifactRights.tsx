// Rechte an einem einzelnen Doc, Design oder Whiteboard eines geteilten Projekts: Knopf „Rechte …“ mit Dialog
// (Besitzer/Admins legen Einschränkungen je Mitglied oder für alle fest) und Hinweis-Chip „Nur lesen/kommentieren“.
// Ehrlich: Eingeschränkt wird nur das Bearbeiten (der Server nimmt Änderungen nicht an). Lesen lässt sich innerhalb
// eines Projekts nicht einschränken – alle Mitglieder haben denselben Schlüssel. Vertrag: packages/protocol/src/wire-share.ts.
import { useState } from 'react'
import { Lock } from 'lucide-react'
import type { ArtifactKey, ArtifactRights, ArtifactRightsMember, ArtifactRole } from '@shared/api/share'
import { useApi } from '../../lib/api'
import { Select } from '../controls'
import { Modal, Spinner } from '../ui'
import { onShareEvent, useShareAct, useSyncReady } from './shareApi'
import { ROLE_LABELS } from './shareModel'

type Choice = 'inherit' | ArtifactRole

const CHOICES: { value: Choice; label: string; description: string }[] = [
  { value: 'inherit', label: 'Wie im Projekt', description: 'Bearbeiten, wenn die Rolle im Projekt es erlaubt.' },
  { value: 'commenter', label: 'Nur kommentieren', description: 'Sieht und kommentiert das Artefakt, ändert es nicht.' },
  { value: 'viewer', label: 'Nur lesen', description: 'Sieht das Artefakt, ändert und kommentiert es nicht.' }
]

export const RESTRICTION_LABEL: Record<ArtifactRole, string> = { viewer: 'Nur lesen', commenter: 'Nur kommentieren' }

/** Eigene Einschränkung an einem Artefakt laut letztem Abgleich (ohne Netz); null = frei oder nicht geteilt */
export function useArtifactLock(projectId: string | null | undefined, artifact: ArtifactKey): ArtifactRole | null {
  const access = useApi('share.artifactAccess', projectId ? [projectId, artifact] : null, onShareEvent)
  return access.data?.restricted ?? null
}

/** Kleiner Hinweis im Kopf eines Editors */
export function ArtifactLockChip({ role, kind }: { role: ArtifactRole; kind: 'doc' | 'design' }) {
  const what = kind === 'doc' ? 'dieses Doc' : 'dieses Design'
  return (
    <span
      className="inline-flex h-7 flex-none items-center gap-1 rounded-md bg-warn-bg px-2 text-[12px] text-text2"
      title={
        role === 'viewer'
          ? `In diesem geteilten Projekt darfst du ${what} nur lesen – auch nicht kommentieren.`
          : `In diesem geteilten Projekt darfst du ${what} kommentieren, aber nicht ändern.`
      }
    >
      <Lock size={12} /> {RESTRICTION_LABEL[role]}
    </span>
  )
}

/** Knopf „Rechte …“: nur in mit Personen geteilten Projekten, für Verwaltende (ändern) und Eingeschränkte (ansehen) */
export function ArtifactRightsButton({ projectId, artifact, title }: { projectId: string; artifact: ArtifactKey; title: string }) {
  const sync = useSyncReady()
  const rights = useApi('share.artifactRights', sync.ready ? [projectId, artifact] : null, onShareEvent)
  const [open, setOpen] = useState(false)
  const d = rights.data
  if (!d?.shared || (!d.canManage && !d.mine && !d.everyone)) return null
  const noun = artifact.startsWith('doc:') ? 'dieses Doc' : 'dieses Design'
  return (
    <>
      <button
        type="button"
        title={`Rechte für ${noun} …`}
        aria-label={`Rechte für ${noun}`}
        className="no-drag flex h-8 flex-none items-center gap-1.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap text-text2 transition-colors hover:bg-hover hover:text-ink"
        onClick={() => setOpen(true)}
      >
        <Lock size={14} strokeWidth={1.8} />
        <span>Rechte</span>
      </button>
      {open && <ArtifactRightsDialog rights={d} title={title} onChange={() => rights.reload()} onClose={() => setOpen(false)} />}
    </>
  )
}

function ArtifactRightsDialog({ rights, title, onChange, onClose }: { rights: ArtifactRights; title: string; onChange: () => void; onClose: () => void }) {
  const call = useShareAct()
  const [d, setD] = useState(rights)
  const [busy, setBusy] = useState<string | null>(null)
  const kind = d.artifact.startsWith('doc:') ? 'Doc' : 'Design'
  const set = async (account: string, choice: Choice) => {
    setBusy(account)
    const next = await call('share.setArtifactRight', d.projectId, d.artifact, account, choice === 'inherit' ? null : choice)
    setBusy(null)
    if (next) {
      setD(next)
      onChange()
    }
  }
  return (
    <Modal title={`Rechte für „${title}“`} onClose={onClose} width={560}>
      <div className="@container flex flex-col gap-4 pb-1">
        <p className="m-0 rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          Hier lässt sich nur das <strong>Bearbeiten</strong> einschränken – der Server nimmt Änderungen an diesem {kind} dann nicht an.
          <strong> Lesen</strong> kann jedes Mitglied des Projekts weiterhin: Alle haben denselben Schlüssel. Soll jemand nur dieses
          {` ${kind}`} sehen, teile es über einen Lese-Link oder lege es in ein eigenes Projekt und teile das.
        </p>
        {!d.canManage ? (
          <span className="text-[13.5px] text-text2">
            {d.mine ? `Du darfst dieses ${kind} hier ${d.mine === 'viewer' ? 'nur lesen' : 'nur kommentieren'}.` : `Du darfst dieses ${kind} bearbeiten.`} Festgelegt wird das von
            Besitzern und Admins des Projekts.
          </span>
        ) : (
          <>
            <Row
              name="Alle mit Schreibrecht"
              hint="außer Besitzern und Admins"
              value={d.everyone ?? 'inherit'}
              busy={busy === '*'}
              onChange={(c) => void set('*', c)}
            />
            <div className="flex flex-col">
              {d.members.map((m) => (
                <MemberRight key={m.account} m={m} everyone={d.everyone} busy={busy === m.account} onChange={(c) => void set(m.account, c)} />
              ))}
            </div>
          </>
        )}
        <span className="text-[12px] leading-relaxed text-muted">
          Kommentare bleiben derzeit auf dem Gerät, auf dem sie geschrieben wurden; „Nur kommentieren“ heißt beim Abgleich: nicht bearbeiten.
          Wirksam auf anderen Geräten nach deren nächstem Abgleich.
        </span>
      </div>
    </Modal>
  )
}

function MemberRight({ m, everyone, busy, onChange }: { m: ArtifactRightsMember; everyone: ArtifactRole | null; busy: boolean; onChange: (c: Choice) => void }) {
  const fixed = m.exempt ? (m.role === 'owner' || m.role === 'admin' ? 'nicht einschränkbar' : 'ändert ohnehin nichts') : null
  return (
    <Row
      name={m.email}
      self={m.self}
      hint={`${ROLE_LABELS[m.role]} im Projekt${!fixed && !m.restricted && everyone ? ` · gilt: ${RESTRICTION_LABEL[everyone]} (alle)` : ''}`}
      value={m.restricted ?? 'inherit'}
      fixed={fixed}
      busy={busy}
      onChange={onChange}
    />
  )
}

function Row({ name, hint, self, value, fixed, busy, onChange }: { name: string; hint: string; self?: boolean; value: Choice; fixed?: string | null; busy: boolean; onChange: (c: Choice) => void }) {
  return (
    <div className="flex flex-col gap-2 border-b border-line-soft py-2.5 last:border-0 @[440px]:flex-row @[440px]:items-center @[440px]:gap-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[14px]">
          {name}
          {self && <span className="ml-2 text-[12px] text-muted">du</span>}
        </span>
        <span className="text-[12px] text-muted">{hint}</span>
      </div>
      <div className="flex flex-none items-center gap-2">
        {busy && <Spinner />}
        {fixed ? (
          <span className="px-2 text-[13px] text-muted">{fixed}</span>
        ) : (
          <Select size="sm" label={`Rechte von ${name}`} value={value} options={CHOICES} width={260} disabled={busy} onChange={onChange} />
        )}
      </div>
    </div>
  )
}
