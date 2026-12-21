// Rechte an einem einzelnen Doc, Design oder Whiteboard eines geteilten Projekts: Knopf „Rechte …“ mit Dialog
// (Besitzer/Admins legen Einschränkungen je Mitglied oder für alle fest) und Hinweis-Chip „Nur lesen/kommentieren“.
// Ehrlich: Eingeschränkt wird nur das Bearbeiten (der Server nimmt Änderungen nicht an). Lesen lässt sich innerhalb
// eines Projekts nicht einschränken – alle Mitglieder haben denselben Schlüssel. Vertrag: packages/protocol/src/wire-share.ts.
import { useState } from 'react'
import { Lock } from 'lucide-react'
import type { ArtifactKey, ArtifactRights, ArtifactRightsMember, ArtifactRole } from '@shared/api/share'
import { useApi } from '../../lib/api'
import { translatedLabels } from '../../lib/format'
import { Select } from '../controls'
import { Modal, Spinner } from '../ui'
import { onShareEvent, useShareAct, useSyncReady } from './shareApi'
import { ROLE_LABELS } from './shareModel'
import { t } from '@shared/i18n'

type Choice = 'inherit' | ArtifactRole

const choices = (): { value: Choice; label: string; description: string }[] => [
  { value: 'inherit', label: t('Like in the project'), description: t('Edit if the role in the project allows it.') },
  { value: 'commenter', label: t('Comment only'), description: t('Sees and comments on the artifact, does not change it.') },
  { value: 'viewer', label: t('Read only'), description: t('Sees the artifact, does not change or comment on it.') }
]

export const RESTRICTION_LABEL: Record<ArtifactRole, string> = translatedLabels({ viewer: 'Read only', commenter: 'Comment only' })

/** Text with **bold** parts (markers kept in the translation) */
function withBold(text: string) {
  return text.split('**').map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))
}

/** Eigene Einschränkung an einem Artefakt laut letztem Abgleich (ohne Netz); null = frei oder nicht geteilt */
export function useArtifactLock(projectId: string | null | undefined, artifact: ArtifactKey): ArtifactRole | null {
  const access = useApi('share.artifactAccess', projectId ? [projectId, artifact] : null, onShareEvent)
  return access.data?.restricted ?? null
}

/** Kleiner Hinweis im Kopf eines Editors */
export function ArtifactLockChip({ role, kind }: { role: ArtifactRole; kind: 'doc' | 'design' }) {
  return (
    <span
      className="inline-flex h-7 flex-none items-center gap-1 rounded-md bg-warn-bg px-2 text-[12px] text-text2"
      title={
        role === 'viewer'
          ? kind === 'doc'
            ? t('In this shared project you may only read this doc – not comment either.')
            : t('In this shared project you may only read this design – not comment either.')
          : kind === 'doc'
            ? t('In this shared project you may comment on this doc, but not change it.')
            : t('In this shared project you may comment on this design, but not change it.')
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
  const label = artifact.startsWith('doc:') ? t('Permissions for this doc') : t('Permissions for this design')
  return (
    <>
      <button
        type="button"
        title={`${label} …`}
        aria-label={label}
        className="no-drag flex h-8 flex-none items-center gap-1.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap text-text2 transition-colors hover:bg-hover hover:text-ink"
        onClick={() => setOpen(true)}
      >
        <Lock size={14} strokeWidth={1.8} />
        <span>{t('Permissions')}</span>
      </button>
      {open && <ArtifactRightsDialog rights={d} title={title} onChange={() => rights.reload()} onClose={() => setOpen(false)} />}
    </>
  )
}

function ArtifactRightsDialog({ rights, title, onChange, onClose }: { rights: ArtifactRights; title: string; onChange: () => void; onClose: () => void }) {
  const call = useShareAct()
  const [d, setD] = useState(rights)
  const [busy, setBusy] = useState<string | null>(null)
  const isDoc = d.artifact.startsWith('doc:')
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
    <Modal title={t('Permissions for “{title}”', { title })} onClose={onClose} width={560}>
      <div className="@container flex flex-col gap-4 pb-1">
        <p className="m-0 rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          {withBold(
            isDoc
              ? t('Only **editing** can be restricted here – the server then no longer accepts changes to this doc. **Reading** stays possible for every project member: everyone has the same key. If someone should only see this doc, share it via a read link or put it in a project of its own and share that.')
              : t('Only **editing** can be restricted here – the server then no longer accepts changes to this design. **Reading** stays possible for every project member: everyone has the same key. If someone should only see this design, share it via a read link or put it in a project of its own and share that.')
          )}
        </p>
        {!d.canManage ? (
          <span className="text-[13.5px] text-text2">
            {d.mine === 'viewer'
              ? isDoc
                ? t('You may only read this doc here.')
                : t('You may only read this design here.')
              : d.mine
                ? isDoc
                  ? t('You may only comment on this doc here.')
                  : t('You may only comment on this design here.')
                : isDoc
                  ? t('You may edit this doc.')
                  : t('You may edit this design.')}{' '}
            {t('The project’s owners and admins decide this.')}
          </span>
        ) : (
          <>
            <Row
              name={t('Everyone with write access')}
              hint={t('except owners and admins')}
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
          {t('Comments currently stay on the device where they were written; “Comment only” means when syncing: do not edit. Takes effect on other devices after their next sync.')}
        </span>
      </div>
    </Modal>
  )
}

function MemberRight({ m, everyone, busy, onChange }: { m: ArtifactRightsMember; everyone: ArtifactRole | null; busy: boolean; onChange: (c: Choice) => void }) {
  const fixed = m.exempt ? (m.role === 'owner' || m.role === 'admin' ? t('cannot be restricted') : t('changes nothing anyway')) : null
  return (
    <Row
      name={m.email}
      self={m.self}
      hint={
        !fixed && !m.restricted && everyone
          ? t('{role} in the project · applies: {restriction} (everyone)', { role: ROLE_LABELS[m.role], restriction: RESTRICTION_LABEL[everyone] })
          : t('{role} in the project', { role: ROLE_LABELS[m.role] })
      }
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
          {self && <span className="ml-2 text-[12px] text-muted">{t('you')}</span>}
        </span>
        <span className="text-[12px] text-muted">{hint}</span>
      </div>
      <div className="flex flex-none items-center gap-2">
        {busy && <Spinner />}
        {fixed ? (
          <span className="px-2 text-[13px] text-muted">{fixed}</span>
        ) : (
          <Select size="sm" label={t('Permissions of {name}', { name })} value={value} options={choices()} width={260} disabled={busy} onChange={onChange} />
        )}
      </div>
    </div>
  )
}
