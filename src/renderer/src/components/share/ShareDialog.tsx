// Teilen-Dialog am Projekt oder an einem einzelnen Stück (Artefakt, Doc, Chat; ohne Projekt immer einzeln, sync/pieces.ts): Person per E-Mail hinzufügen (Sicherheitscode vergleichen → Rolle → teilen),
// Wer Zugriff hat (nur Eingeladene, ganze Organisation oder Team, Access.tsx), Mitglieder (Rolle ändern, entfernen), Lese-Links (Momentaufnahme) anlegen, kopieren, aktualisieren, löschen.
// Ohne eingerichteten Speicherort/Schlüssel nur ein Hinweis mit Weg in die Einstellungen.
import { useEffect, useRef, useState } from 'react'
import { Copy, Link2, LogOut, RefreshCw, Trash2, UserPlus, Users } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import { INBOX_PROJECT_ID } from '@shared/types'
import type { OrgDetail, PieceKind, ProjectShare, RenderedPage, ShareLink, ShareMember, ShareRole } from '@shared/api/share'
import { friendlyError, invoke, useApi } from '../../lib/api'
import { cx, translatedLabels } from '../../lib/format'
import { pieceOf, useStore, type PieceRef } from '../../lib/store'
import { toast } from '../../lib/toast'
import { Checkbox, Select, confirmDialog } from '../controls'
import { Button, IconButton, Modal, Spinner, inputCls } from '../ui'
import { Access } from './Access'
import { NeedsSetup, SafetyCode, SafetyStatus } from './parts'
import { ScopeNote, ThreadCopy } from './ShareScope'
import { onShareEvent, useShareAct, useSyncReady } from './shareApi'
import { ASSIGNABLE_ROLES, EXPIRY_OPTIONS, ROLE_HINTS, ROLE_LABELS, canCreateLinks, canEditMember, canManage, dateText, expiryDays, expiryText, linkScopeText, linkTargetOf, type ExpiryChoice, type LinkTargetValue } from './shareModel'
import { LinkTargetPicker } from './LinkTarget'
import { t, tn } from '@shared/i18n'

const roleOptions = () => ASSIGNABLE_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r], description: ROLE_HINTS[r] }))
/** Besitzer können die Rolle Besitzer weitergeben (sonst kommt ein alleiniger Besitzer nie aus dem Projekt) */
const ownerRoleOptions = (): { value: ShareRole; label: string; description: string }[] => [
  ...roleOptions(),
  { value: 'owner', label: ROLE_LABELS.owner, description: t('Manages everything, including other owners.') }
]

export type { PieceRef }

/**
 * Knopf im Projekt-, Thread-, Doc- oder Artefaktkopf; im schmalen Kopf nur das Symbol. threadId: bietet „Als Kopie
 * teilen“ an. piece: das Stück selbst – ohne Projekt wird es direkt einzeln geteilt, in einem Projekt gibt es die Wahl
 * „Ganzes Projekt“ / „Nur dieses Stück“. Der Dialog lebt im Store (App.tsx): das Stück zieht dabei in seine Hülle um,
 * die Ansicht darunter darf sich neu aufbauen.
 */
export function ShareButton({ projectId, threadId, compact, piece }: { projectId: string | null; threadId?: string | null; compact?: boolean; piece?: PieceRef }) {
  const s = useStore()
  if (!projectId || (isUnshareable(projectId) && !piece)) return null
  return (
    <button
      aria-label={t('Share')}
      title={t('Share')}
      className="no-drag flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap text-text2 transition-colors hover:bg-hover hover:text-ink"
      onClick={() => s.setDialog({ kind: 'share', projectId, threadId: threadId ?? null, piece: piece ?? null })}
    >
      <Users size={15} strokeWidth={1.8} className="flex-none" />
      {!compact && <span className="hidden @[560px]:inline">{t('Share')}</span>}
    </button>
  )
}

/** „Ohne Projekt“ (Eingang) oder gar kein Projekt: geteilt wird dort nur einzeln (eigene Hülle je Stück) */
export function isUnshareable(projectId: string | null | undefined): projectId is null | undefined | typeof INBOX_PROJECT_ID {
  return !projectId || projectId === INBOX_PROJECT_ID
}

const PIECE_WORD: Record<PieceKind, string> = translatedLabels({ artifact: 'this artifact', doc: 'this doc', thread: 'this chat' })

/**
 * Hülle für ein Stück anlegen bzw. finden (share.pieceStart). Was dieser Dialog angelegt hat, löst release() beim
 * Schließen wieder auf, solange nichts geteilt wurde (der Hauptprozess prüft das: ohne Sync-Objekt nie geteilt). Das
 * gilt auch, wenn der Dialog anders verschwindet (Unmount) oder das Anlegen erst danach fertig wird; was trotzdem liegen
 * bleibt, räumt der nächste Start auf (pieces.ts releaseStale).
 */
export function usePieceHull(): { start: (p: PieceRef) => Promise<string | null>; release: () => void } {
  const s = useStore()
  const started = useRef<{ hull: string; piece: PieceRef } | null>(null)
  const gone = useRef(false)
  const giveBack = (cur: { hull: string; piece: PieceRef }) => {
    void invoke('share.pieceRelease', cur.hull)
      .then((back) => {
        if (back && cur.piece.kind === 'thread' && s.view === 'project' && s.projectId === cur.hull && s.threadId === cur.piece.itemId) s.openThread(INBOX_PROJECT_ID, cur.piece.itemId)
      })
      .catch(() => undefined)
  }
  const release = () => {
    const cur = started.current
    started.current = null
    if (cur) giveBack(cur)
  }
  const releaseRef = useRef(release)
  releaseRef.current = release
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      releaseRef.current()
    }
  }, [])
  const start = async (p: PieceRef) => {
    const r = await invoke('share.pieceStart', p.kind, p.itemId).catch((e: unknown) => {
      if (!gone.current) toast.error(friendlyError(e))
      return null
    })
    if (!r) return null
    // Dialog ist inzwischen weg: gleich wieder freigeben (der Hauptprozess lässt geteilte Hüllen ohnehin stehen)
    if (gone.current) {
      giveBack({ hull: r.projectId, piece: p })
      return null
    }
    started.current = { hull: r.projectId, piece: p }
    // Ein offener Chat zieht mit (die Ansicht braucht sein Projekt)
    if (p.kind === 'thread' && s.view === 'project' && s.threadId === p.itemId && s.projectId !== r.projectId) s.openThread(r.projectId, p.itemId)
    return r.projectId
  }
  return { start, release }
}

export function ShareDialog({ projectId, threadId, piece, onClose }: { projectId: string | null; threadId?: string | null; piece?: PieceRef | null; onClose: () => void }) {
  const s = useStore()
  const sync = useSyncReady()
  // Stand beim Öffnen festhalten: zieht das Stück gleich in seine Hülle, ändert sich das Projekt der Ansicht darunter
  const [origin] = useState(projectId)
  const already = pieceOf(s, origin)
  const loose = isUnshareable(origin)
  const name = s.projects.find((p) => p.id === origin)?.name
  const hulls = usePieceHull()
  const [mode, setMode] = useState<'project' | 'piece'>(loose || already ? 'piece' : 'project')
  const [hull, setHull] = useState<string | null>(already?.projectId ?? null)
  const [starting, setStarting] = useState(false)
  const option = useApi('share.pieceOption', piece && !loose && !already && sync.ready ? [piece.kind, piece.itemId] : null)
  const close = () => {
    hulls.release()
    onClose()
  }
  const startPiece = async () => {
    if (!piece || hull) return
    setStarting(true)
    const h = await hulls.start(piece).finally(() => setStarting(false))
    if (h) setHull(h)
    else if (!loose) setMode('project')
  }
  // Ohne Projekt: gleich einzeln teilen, keine Zwischenfrage
  useEffect(() => {
    if (loose && piece && sync.ready && !hull && !starting) void startPiece()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loose, sync.ready])
  const title =
    piece && (mode === 'piece' || loose)
      ? t('Share “{name}”', { name: piece.title })
      : already
        ? t('Share “{name}”', { name: already.title })
        : loose
          ? t('Share')
          : name
            ? t('Share “{name}”', { name })
            : t('Share project')
  const choose = (m: 'project' | 'piece') => {
    if (m === mode) return
    setMode(m)
    if (m === 'piece') void startPiece()
    else {
      hulls.release()
      setHull(null)
    }
  }
  return (
    <Modal title={title} onClose={close} width={600}>
      <div className="@container flex flex-col gap-5 pb-1">
        {!sync.loaded ? (
          <Spinner />
        ) : !sync.ready ? (
          <NeedsSetup />
        ) : (
          <>
            {piece && !loose && !already && (
              <ScopeChoice piece={piece} projectName={name ?? t('Project')} mode={mode} onMode={choose} reason={option.data && !option.data.allowed ? option.data.reason : null} loading={!option.data && !option.error} />
            )}
            {mode === 'piece' ? (
              hull ? (
                <ShareBody projectId={hull} threadId={null} piece={piece ?? (already ? { kind: already.kind, itemId: already.itemId, title: already.title } : null)} onClose={close} />
              ) : (
                <span className="flex items-center gap-2 text-[13px] text-muted">
                  <Spinner /> {t('Preparing to share …')}
                </span>
              )
            ) : origin ? (
              <ShareBody projectId={origin} threadId={threadId ?? null} piece={null} onClose={close} />
            ) : null}
          </>
        )}
      </div>
    </Modal>
  )
}

/** Stück in einem Projekt: das ganze Projekt teilen oder nur dieses Stück (eigener Schlüssel, eigene Personen) */
function ScopeChoice({
  piece,
  projectName,
  mode,
  onMode,
  reason,
  loading
}: {
  piece: PieceRef
  projectName: string
  mode: 'project' | 'piece'
  onMode: (m: 'project' | 'piece') => void
  reason: string | null
  loading: boolean
}) {
  const opt = (m: 'project' | 'piece', label: string, hint: string, disabled: boolean) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === m}
      disabled={disabled}
      onClick={() => onMode(m)}
      className={cx(
        'flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left transition-colors',
        mode === m ? 'border-ink bg-raised' : 'border-line2 hover:bg-hover',
        disabled && 'cursor-not-allowed opacity-55 hover:bg-transparent'
      )}
    >
      <span className="text-[13.5px] font-medium text-ink">{label}</span>
      <span className="text-[12px] leading-snug text-muted">{hint}</span>
    </button>
  )
  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" aria-label={t('What to share')} className="flex flex-col gap-2 @[480px]:flex-row">
        {opt('project', t('Whole project'), t('“{name}” with everything in it', { name: projectName }), false)}
        {opt('piece', t('Only this piece'), t('Only {piece}, with its own key', { piece: PIECE_WORD[piece.kind] }), loading || !!reason)}
      </div>
      {reason && <span className="text-[12.5px] leading-relaxed text-muted">{reason}</span>}
    </div>
  )
}

function ShareBody({ projectId, threadId, piece, onClose }: { projectId: string; threadId: string | null; piece: PieceRef | null; onClose: () => void }) {
  const share = useApi('share.get', [projectId], onShareEvent)
  const d = share.data ?? null
  // Organisation einmal laden: Stand oben und Mitgliederliste brauchen dieselbe
  const org = useApi('org.get', d?.scope === 'org' && d.orgId ? [d.orgId] : null, onShareEvent)
  // Die Aufrufe liefern den neuen Stand mit; neu geladen wird trotzdem, damit nichts Veraltetes stehen bleibt
  const update = () => share.reload()
  if (share.error && !d) return <span className="text-[13.5px] text-text2">{share.error}</span>
  if (!d) return <Spinner />
  const manage = canManage(d.myRole)
  const links = canCreateLinks(d.myRole)
  return (
    <>
      <ScopeNote share={d} org={org.data ?? null} fromThread={!!threadId} piece={piece ? PIECE_WORD[piece.kind] : null} />
      <Access share={d} onMoved={() => share.reload()} />
      {manage && <AddPerson projectId={projectId} onShared={update} />}
      <Members share={d} org={org.data ?? null} onChange={update} onLeft={onClose} />
      {links && <Links share={d} piece={piece} onChange={() => share.reload()} />}
      {links && threadId && <ThreadCopy projectId={projectId} threadId={threadId} onCreated={() => share.reload()} />}
      {d.myRole === 'guest' && (
        <span className="text-[12.5px] leading-relaxed text-muted">
          {t('As a guest you only see this project and only the owner among the members. You cannot create read links to the outside.')}
        </span>
      )}
    </>
  )
}

function SectionTitle({ children }: { children: string }) {
  return <h3 className="m-0 text-[13px] font-medium text-muted">{children}</h3>
}

// ---------------------------------------------------------------- Person hinzufügen

function AddPerson({ projectId, onShared }: { projectId: string; onShared: (s: ProjectShare | undefined) => void }) {
  const call = useShareAct()
  const [email, setEmail] = useState('')
  const [found, setFound] = useState<{ email: string; safetyCode: string } | null>(null)
  const [notFound, setNotFound] = useState<string | null>(null)
  const [matched, setMatched] = useState(false)
  const [role, setRole] = useState<ShareRole>('viewer')
  const [busy, setBusy] = useState(false)
  const reset = () => {
    setEmail('')
    setFound(null)
    setNotFound(null)
    setMatched(false)
    setRole('viewer')
  }

  if (!found)
    return (
      <form
        className="flex flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault()
          const addr = email.trim()
          setBusy(true)
          setNotFound(null)
          const r = await call('share.lookup', addr)
          setBusy(false)
          if (r === null) setNotFound(addr)
          else if (r) {
            setFound(r)
            setMatched(false)
          }
        }}
      >
        <SectionTitle>{t('Add person')}</SectionTitle>
        <div className="flex gap-2">
          <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" aria-label={t('Email address')} />
          <Button type="submit" variant="primary" disabled={busy || !email.includes('@')}>
            {busy ? <Spinner /> : <UserPlus size={14} />} {t('Next')}
          </Button>
        </div>
        {notFound && (
          <span className="text-[12.5px] leading-relaxed text-text2">
            {t('There is no set-up account for {email} yet. Ask the person to open {product} and set up the same storage location under Settings → Storage & key.', { email: notFound, product: PRODUCT_NAME })}
          </span>
        )}
      </form>
    )

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line2 p-3.5">
      <SectionTitle>{t('Share with {email}', { email: found.email })}</SectionTitle>
      <div className="flex flex-col gap-2">
        <span className="text-[13px] leading-relaxed text-text2">
          {t(
            'Compare this safety code outside the app, e.g. on the phone or in person. Only if it is the same for both of you are you really sharing with this person. The other person sees it after sharing under “Shared with me” (or before that in their own share dialog when they enter your address).'
          )}
        </span>
        <SafetyCode code={found.safetyCode} className="rounded-lg bg-raised px-3 py-2" />
        {!matched ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => setMatched(true)}>
              {t('Code matches')}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                reset()
                toast.info(t('Canceled – do not share if the code differs'))
              }}
            >
              {t('Does not match – cancel')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
            <Select label={t('Role')} value={role} onChange={setRole} options={roleOptions()} width={300} className="@[480px]:max-w-[220px]" />
            <div className="flex gap-2">
              <Button
                variant="primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  // Der eben verglichene Code geht mit: nur wenn er noch passt, wird geteilt und die Person als bestätigt gemerkt
                  const r = await call('share.add', projectId, found.email, role, found.safetyCode)
                  if (r) {
                    toast.success(t('Shared with {email}', { email: found.email }))
                    reset()
                  }
                  setBusy(false)
                  onShared(r)
                }}
              >
                {busy ? <Spinner /> : null} {t('Share')}
              </Button>
              <Button variant="ghost" onClick={reset}>
                {t('Cancel')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- Mitglieder

function Members({ share, org, onChange, onLeft }: { share: ProjectShare; org: OrgDetail | null; onChange: (s: ProjectShare | undefined) => void; onLeft: () => void }) {
  const call = useShareAct()
  const s = useStore()
  const me = share.members.find((m) => m.self)
  // Projekt einer Organisation: deren Mitglieder kommen über die Organisation und werden dort verwaltet, nicht hier
  const viaOrg = new Set(share.scope === 'org' ? (org?.members ?? []).map((m) => m.account) : [])
  return (
    <div className="flex flex-col gap-2">
      <SectionTitle>{t('People with access')}</SectionTitle>
      {share.scope === 'org' && (
        <span className="text-[12.5px] leading-relaxed text-muted">
          {org
            ? t('Members of the organization “{name}” have access as long as they are members there. Add and remove them under', { name: org.name })
            : t('Members of the organization have access as long as they are members there. Add and remove them under')}{' '}
          <button className="text-text2 underline decoration-line3 underline-offset-2 hover:text-ink" onClick={() => s.openSettings('org')}>
            {t('Settings → Organization')}
          </button>
          .
        </span>
      )}
      {share.rotationDue && (
        <span className="rounded-lg bg-warn-bg px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          {t('After the removal the project’s key is changed. That happens on its own as soon as an authorized device is online.')}
        </span>
      )}
      {share.members.length === 0 ? (
        <span className="text-[13px] text-muted">{t('Not shared with anyone yet.')}</span>
      ) : (
        <div className="flex flex-col">
          {share.members.map((m) => (
            <MemberRow key={m.account} m={m} share={share} viaOrg={viaOrg.has(m.account)} onChange={onChange} />
          ))}
        </div>
      )}
      {me && me.role !== 'owner' && (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onClick={async () => {
            const ok = await confirmDialog(t('The project stays on this device as a copy but is no longer synced. You will not see anything new afterwards.'), {
              title: t('Leave project?'),
              confirmLabel: t('Leave'),
              danger: true
            })
            if (ok && (await call('share.leave', share.projectId))) {
              toast.success(t('Left project'))
              s.reloadProjects()
              onLeft()
            }
          }}
        >
          <LogOut size={13} /> {t('Leave project')}
        </Button>
      )}
    </div>
  )
}

function MemberRow({ m, share, viaOrg, onChange }: { m: ShareMember; share: ProjectShare; viaOrg: boolean; onChange: (s: ProjectShare | undefined) => void }) {
  const call = useShareAct()
  const [busy, setBusy] = useState(false)
  const editable = canEditMember(share.myRole, m) && !viaOrg
  return (
    <div className="flex flex-col gap-2 border-b border-line-soft py-2.5 last:border-0 @[480px]:flex-row @[480px]:items-start @[480px]:gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-[14px]">
          {m.email}
          {m.self && <span className="ml-2 text-[12px] text-muted">{t('you')}</span>}
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {!m.self && <SafetyStatus code={m.safetyCode} verified={m.verified} onVerify={() => call('share.verify', m.account, m.safetyCode ?? '').then(() => onChange(undefined))} />}
          {m.awaitingKey && <span className="text-[12px] text-muted">{t('Waiting for key')}</span>}
        </span>
      </div>
      <div className="flex flex-none items-center gap-1">
        {editable ? (
          <Select
            size="sm"
            label={t('Role of {email}', { email: m.email })}
            value={m.role}
            options={share.myRole === 'owner' ? ownerRoleOptions() : roleOptions()}
            width={300}
            disabled={busy}
            onChange={async (role) => {
              setBusy(true)
              onChange(await call('share.setRole', share.projectId, m.account, role))
              setBusy(false)
            }}
          />
        ) : (
          <span className="px-2 text-[13px] text-text2">{ROLE_LABELS[m.role]}</span>
        )}
        {editable && (
          <IconButton
            label={t('Remove {name}', { name: m.email })}
            disabled={busy}
            onClick={async () => {
              const ok = await confirmDialog(
                (() => {
                  const [before, after] = t('{email} loses access. What the person has already seen stays with them. They will not see anything new.').split('{email}')
                  return (
                    <>
                      {before}
                      <strong>{m.email}</strong>
                      {after}
                    </>
                  )
                })(),
                { title: t('Remove person?'), confirmLabel: t('Remove'), danger: true }
              )
              if (!ok) return
              setBusy(true)
              onChange(await call('share.remove', share.projectId, m.account))
              setBusy(false)
            }}
          >
            <Trash2 size={14} />
          </IconButton>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- Links

function Links({ share, piece, onChange }: { share: ProjectShare; piece: PieceRef | null; onChange: () => void }) {
  const call = useShareAct()
  const [expiry, setExpiry] = useState<ExpiryChoice>('7')
  const [password, setPassword] = useState('')
  // Einzelnes Stück: der Link zeigt genau dieses Stück (Artefakt bzw. Doc wie im Lese-Link-Dialog), keine Auswahl
  const [target, setTarget] = useState<LinkTargetValue>(piece?.kind === 'artifact' ? `artifact:${piece.itemId}` : piece?.kind === 'doc' ? `doc:${piece.itemId}` : 'project')
  // „Skripte ausführen“ (Standard an): Seiten und Boards mit Skripten laufen im Link wie in der App
  const [scripts, setScripts] = useState(true)
  const [busy, setBusy] = useState(false)
  const [fresh, setFresh] = useState<Record<string, ShareLink>>({})
  const passwordTooShort = password.length > 0 && password.length < 8
  const links = share.links.map((l) => fresh[l.id] ?? l)
  return (
    <div className="flex flex-col gap-2">
      <SectionTitle>{t('Read links')}</SectionTitle>
      <span className="text-[12.5px] leading-relaxed text-muted">
        {t('A link is a snapshot: it shows the state when it was created or last updated. Anyone with the address can read it – without an account.')}
      </span>
      {links.length > 0 && (
        <div className="flex flex-col gap-2">
          {links.map((l) => (
            <LinkRow
              key={l.id}
              l={l}
              onRefreshed={(n) => setFresh({ ...fresh, [n.id]: n })}
              onDeleted={onChange}
            />
          ))}
        </div>
      )}
      {links.length > 0 && <span className="pt-1 text-[13px] font-medium text-text2">{t('Create another link')}</span>}
      {!piece && <LinkTargetPicker projectId={share.projectId} value={target} onChange={setTarget} />}
      <div className="flex flex-col gap-1">
        <input
          type="password"
          autoComplete="new-password"
          className={cx(inputCls, 'h-8 @[480px]:max-w-[320px]')}
          placeholder={t('Set a password (optional)')}
          aria-label={t('Password for the link (optional)')}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <span className={cx('text-[12px]', passwordTooShort ? 'text-danger' : 'text-muted')}>
          {passwordTooShort
            ? t('At least 8 characters.')
            : t('With a password the address alone is not enough. Pass on the password separately – it cannot be shown later.')}
        </span>
      </div>
      {/* Nur wo Seiten oder Boards mitkommen: ganzes Projekt, Artefakt, Design */}
      {!/^(thread|doc):/.test(target) && (
      <label className="flex items-start gap-2 text-[13px] text-text2">
        <Checkbox checked={scripts} onChange={setScripts} label={t('Run scripts')} testId="link-scripts" />
        <span className="leading-snug">
          {t('Run scripts')}
          <span className="block text-[12px] text-muted">{t('Pages and designs with interactive parts run in the link like in the app. Live data stays at the state shown.')}</span>
        </span>
      </label>
      )}
      <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
        <Select label={t('Link expiry')} value={expiry} onChange={setExpiry} options={expirySelect()} className="@[480px]:max-w-[240px]" />
        <Button
          disabled={busy || passwordTooShort}
          className="self-start @[480px]:self-auto"
          onClick={async () => {
            setBusy(true)
            const r = await call('share.linkCreate', share.projectId, expiryDays(expiry), linkTargetOf(target), password || null, { scripts: scripts && !/^(thread|doc):/.test(target) })
            setBusy(false)
            if (r) {
              setPassword('')
              setFresh({ ...fresh, [r.id]: r })
              if (r.url) void navigator.clipboard.writeText(r.url).then(() => toast.success(t('Link created and copied')))
              onChange()
            }
          }}
        >
          {busy ? <Spinner /> : <Link2 size={14} />} {t('Create link')}
        </Button>
      </div>
    </div>
  )
}

/** capture: erfasster Stand der Vorschau beim Aktualisieren (Live-Seiten; null = keiner) */
export function LinkRow({ l, onRefreshed, onDeleted, capture }: { l: ShareLink; onRefreshed: (l: ShareLink) => void; onDeleted: () => void; capture?: () => Promise<RenderedPage | null> }) {
  const call = useShareAct()
  const [busy, setBusy] = useState(false)
  const expired = expiryText(l.expiresAt) === t('Expired')
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-line2 p-3">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px]">
        <span className="text-text2">{t('State of {date}', { date: dateText(l.updatedAt) })}</span>
        {(l.threadId || l.target) && <span className="text-muted">{linkScopeText(l)}</span>}
        <span className={cx(expired ? 'text-danger' : 'text-muted')}>{expiryText(l.expiresAt)}</span>
        {l.hasPassword && <span className="text-muted">{t('With password')}</span>}
        {l.follow && <span className="text-muted">{t('Follows the latest version')}</span>}
      </span>
      {l.url ? (
        <input readOnly className={cx(inputCls, 'h-8 font-mono text-[12px]')} value={l.url} aria-label={t('Link address')} onFocus={(e) => e.currentTarget.select()} />
      ) : (
        <span className="text-[12.5px] text-muted">{t('Only the device where the link was created knows the address.')}</span>
      )}
      {expired ? (
        <span className="text-[12.5px] text-muted">{t('Expired: the content was removed from the server. Create a new link for a new state.')}</span>
      ) : (
        <ExpiryChange l={l} onChanged={onRefreshed} />
      )}
      <div className="flex flex-wrap gap-1">
        {l.url && (
          <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard.writeText(l.url ?? '').then(() => toast.success(t('Link copied')))}>
            <Copy size={13} /> {t('Copy')}
          </Button>
        )}
        {!expired && (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            const r = await call('share.linkRefresh', l.id, capture ? await capture() : null)
            setBusy(false)
            if (r) {
              onRefreshed(r)
              toast.success(t('Snapshot updated – the address stays the same'))
            }
          }}
        >
          <RefreshCw size={13} className={busy ? 'animate-spin' : undefined} /> {t('Update')}
        </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={async () => {
            const ok = await confirmDialog(t('Anyone with the address can no longer open the link afterwards.'), { title: t('Delete link?'), confirmLabel: t('Delete'), danger: true })
            if (ok && (await call('share.linkDelete', l.id))) {
              toast.success(t('Link deleted'))
              onDeleted()
            }
          }}
        >
          <Trash2 size={13} /> {t('Delete')}
        </Button>
      </div>
    </div>
  )
}

export const expirySelect = () => EXPIRY_OPTIONS.map((o) => ({ value: o.value, label: o.value === 'none' ? o.label : tn(o.days ?? 0, 'Expires after 1 day', 'Expires after {count} days') }))

/** Ablauf nachträglich ändern: neue Laufzeit ab jetzt oder ohne Ablauf */
function ExpiryChange({ l, onChanged }: { l: ShareLink; onChanged: (l: ShareLink) => void }) {
  const call = useShareAct()
  const [busy, setBusy] = useState(false)
  return (
    <div className="flex items-center gap-2">
      {/* Ohne Wert zeigt die Auswahl nur den Platzhalter – „Ablauf ändern …“ ist keine wählbare Option */}
      <Select<ExpiryChoice | ''>
        size="sm"
        label={t('Change link expiry')}
        value=""
        placeholder={t('Change expiry …')}
        disabled={busy}
        options={expirySelect()}
        className="max-w-[240px]"
        onChange={async (v) => {
          if (v === '') return
          setBusy(true)
          const r = await call('share.linkSetExpiry', l.id, expiryDays(v))
          setBusy(false)
          if (r) {
            onChanged(r)
            toast.success(r.expiresAt ? t('Expiry changed: {expiry}', { expiry: expiryText(r.expiresAt) }) : t('The link no longer expires'))
          }
        }}
      />
      {busy && <Spinner />}
    </div>
  )
}
