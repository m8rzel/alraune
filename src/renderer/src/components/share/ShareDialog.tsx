// Teilen-Dialog am Projekt oder an einem einzelnen Stück (Artefakt, Doc, Chat; ohne Projekt immer einzeln, sync/pieces.ts): Person per E-Mail hinzufügen (Sicherheitscode vergleichen → Rolle → teilen),
// Wer Zugriff hat (nur Eingeladene, ganze Organisation oder Team, Access.tsx), Mitglieder (Rolle ändern, entfernen), Lese-Links (Momentaufnahme) anlegen, kopieren, aktualisieren, löschen.
// Ohne eingerichteten Speicherort/Schlüssel nur ein Hinweis mit Weg in die Einstellungen.
import { useEffect, useRef, useState } from 'react'
import { Copy, Link2, LogOut, RefreshCw, Trash2, UserPlus, Users } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import { INBOX_PROJECT_ID } from '@shared/types'
import type { OrgDetail, PieceKind, ProjectShare, RenderedPage, ShareLink, ShareMember, ShareRole } from '@shared/api/share'
import { friendlyError, invoke, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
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

const roleOptions = ASSIGNABLE_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r], description: ROLE_HINTS[r] }))
/** Besitzer können die Rolle Besitzer weitergeben (sonst kommt ein alleiniger Besitzer nie aus dem Projekt) */
const ownerRoleOptions: { value: ShareRole; label: string; description: string }[] = [
  ...roleOptions,
  { value: 'owner', label: ROLE_LABELS.owner, description: 'Verwaltet alles, auch andere Besitzer.' }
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
      aria-label="Teilen"
      title="Teilen"
      className="no-drag flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap text-text2 transition-colors hover:bg-hover hover:text-ink"
      onClick={() => s.setDialog({ kind: 'share', projectId, threadId: threadId ?? null, piece: piece ?? null })}
    >
      <Users size={15} strokeWidth={1.8} className="flex-none" />
      {!compact && <span className="hidden @[560px]:inline">Teilen</span>}
    </button>
  )
}

/** „Ohne Projekt“ (Eingang) oder gar kein Projekt: geteilt wird dort nur einzeln (eigene Hülle je Stück) */
export function isUnshareable(projectId: string | null | undefined): projectId is null | undefined | typeof INBOX_PROJECT_ID {
  return !projectId || projectId === INBOX_PROJECT_ID
}

const PIECE_WORD: Record<PieceKind, string> = { artifact: 'dieses Artefakt', doc: 'dieses Doc', thread: 'diesen Chat' }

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
  const title = piece && (mode === 'piece' || loose) ? `„${piece.title}“ teilen` : already ? `„${already.title}“ teilen` : loose ? 'Teilen' : name ? `„${name}“ teilen` : 'Projekt teilen'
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
              <ScopeChoice piece={piece} projectName={name ?? 'Projekt'} mode={mode} onMode={choose} reason={option.data && !option.data.allowed ? option.data.reason : null} loading={!option.data && !option.error} />
            )}
            {mode === 'piece' ? (
              hull ? (
                <ShareBody projectId={hull} threadId={null} piece={piece ?? (already ? { kind: already.kind, itemId: already.itemId, title: already.title } : null)} onClose={close} />
              ) : (
                <span className="flex items-center gap-2 text-[13px] text-muted">
                  <Spinner /> Bereite das Teilen vor …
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
      <div role="radiogroup" aria-label="Was teilen" className="flex flex-col gap-2 @[480px]:flex-row">
        {opt('project', 'Ganzes Projekt', `„${projectName}“ mit allem darin`, false)}
        {opt('piece', 'Nur dieses Stück', `Nur ${PIECE_WORD[piece.kind]}, mit eigenem Schlüssel`, loading || !!reason)}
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
          Als Gast siehst du nur dieses Projekt und von den Mitgliedern nur den Eigentümer. Lese-Links nach außen kannst du nicht anlegen.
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
        <SectionTitle>Person hinzufügen</SectionTitle>
        <div className="flex gap-2">
          <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" aria-label="E-Mail-Adresse" />
          <Button type="submit" variant="primary" disabled={busy || !email.includes('@')}>
            {busy ? <Spinner /> : <UserPlus size={14} />} Weiter
          </Button>
        </div>
        {notFound && (
          <span className="text-[12.5px] leading-relaxed text-text2">
            Unter {notFound} gibt es noch kein eingerichtetes Konto. Bitte die Person, {PRODUCT_NAME} zu öffnen und unter Einstellungen → Speicherort & Schlüssel denselben Speicherort
            einzurichten.
          </span>
        )}
      </form>
    )

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line2 p-3.5">
      <SectionTitle>{`Mit ${found.email} teilen`}</SectionTitle>
      <div className="flex flex-col gap-2">
        <span className="text-[13px] leading-relaxed text-text2">
          Vergleicht diesen Sicherheitscode außerhalb der App, z. B. am Telefon oder persönlich. Nur wenn er bei euch beiden gleich ist, teilst du wirklich mit dieser Person.
          Die andere Person sieht ihn nach dem Teilen unter „Mit mir geteilt“ (oder vorher im eigenen Teilen-Dialog, wenn sie deine Adresse eingibt).
        </span>
        <SafetyCode code={found.safetyCode} className="rounded-lg bg-raised px-3 py-2" />
        {!matched ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => setMatched(true)}>
              Code stimmt
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                reset()
                toast.info('Abgebrochen – bei abweichendem Code nicht teilen')
              }}
            >
              Stimmt nicht – abbrechen
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
            <Select label="Rolle" value={role} onChange={setRole} options={roleOptions} width={300} className="@[480px]:max-w-[220px]" />
            <div className="flex gap-2">
              <Button
                variant="primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  // Der eben verglichene Code geht mit: nur wenn er noch passt, wird geteilt und die Person als bestätigt gemerkt
                  const r = await call('share.add', projectId, found.email, role, found.safetyCode)
                  if (r) {
                    toast.success(`Mit ${found.email} geteilt`)
                    reset()
                  }
                  setBusy(false)
                  onShared(r)
                }}
              >
                {busy ? <Spinner /> : null} Teilen
              </Button>
              <Button variant="ghost" onClick={reset}>
                Abbrechen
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
      <SectionTitle>Personen mit Zugriff</SectionTitle>
      {share.scope === 'org' && (
        <span className="text-[12.5px] leading-relaxed text-muted">
          Mitglieder der Organisation{org ? ` „${org.name}“` : ''} haben Zugriff, solange sie dort Mitglied sind. Hinzufügen und entfernen unter{' '}
          <button className="text-text2 underline decoration-line3 underline-offset-2 hover:text-ink" onClick={() => s.openSettings('org')}>
            Einstellungen → Organisation
          </button>
          .
        </span>
      )}
      {share.rotationDue && (
        <span className="rounded-lg bg-warn-bg px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          Nach dem Entfernen wird der Schlüssel des Projekts gewechselt. Das läuft von selbst, sobald ein berechtigtes Gerät online ist.
        </span>
      )}
      {share.members.length === 0 ? (
        <span className="text-[13px] text-muted">Noch mit niemandem geteilt.</span>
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
            const ok = await confirmDialog('Das Projekt bleibt als Kopie auf diesem Gerät, wird aber nicht mehr abgeglichen. Neues siehst du danach nicht mehr.', {
              title: 'Projekt verlassen?',
              confirmLabel: 'Verlassen',
              danger: true
            })
            if (ok && (await call('share.leave', share.projectId))) {
              toast.success('Projekt verlassen')
              s.reloadProjects()
              onLeft()
            }
          }}
        >
          <LogOut size={13} /> Projekt verlassen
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
          {m.self && <span className="ml-2 text-[12px] text-muted">du</span>}
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {!m.self && <SafetyStatus code={m.safetyCode} verified={m.verified} onVerify={() => call('share.verify', m.account, m.safetyCode ?? '').then(() => onChange(undefined))} />}
          {m.awaitingKey && <span className="text-[12px] text-muted">Wartet auf Schlüssel</span>}
        </span>
      </div>
      <div className="flex flex-none items-center gap-1">
        {editable ? (
          <Select
            size="sm"
            label={`Rolle von ${m.email}`}
            value={m.role}
            options={share.myRole === 'owner' ? ownerRoleOptions : roleOptions}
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
            label={`${m.email} entfernen`}
            disabled={busy}
            onClick={async () => {
              const ok = await confirmDialog(
                <>
                  <strong>{m.email}</strong> verliert den Zugriff. Was die Person schon gesehen hat, bleibt bei ihr. Neues sieht sie nicht mehr.
                </>,
                { title: 'Person entfernen?', confirmLabel: 'Entfernen', danger: true }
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
  // „Skripte ausführen“ (Standard an): Seiten und Boards mit Skripten laufen im Link wie in der App, ohne Netz
  const [scripts, setScripts] = useState(true)
  const [busy, setBusy] = useState(false)
  const [fresh, setFresh] = useState<Record<string, ShareLink>>({})
  const passwordTooShort = password.length > 0 && password.length < 8
  const links = share.links.map((l) => fresh[l.id] ?? l)
  return (
    <div className="flex flex-col gap-2">
      <SectionTitle>Lese-Links</SectionTitle>
      <span className="text-[12.5px] leading-relaxed text-muted">
        Ein Link ist eine Momentaufnahme: Er zeigt den Stand beim Anlegen oder letzten Aktualisieren. Jeder, der die Adresse hat, kann ihn lesen – ohne Konto.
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
      {links.length > 0 && <span className="pt-1 text-[13px] font-medium text-text2">Weiteren Link anlegen</span>}
      {!piece && <LinkTargetPicker projectId={share.projectId} value={target} onChange={setTarget} />}
      <div className="flex flex-col gap-1">
        <input
          type="password"
          autoComplete="new-password"
          className={cx(inputCls, 'h-8 @[480px]:max-w-[320px]')}
          placeholder="Passwort festlegen (optional)"
          aria-label="Passwort für den Link (optional)"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <span className={cx('text-[12px]', passwordTooShort ? 'text-danger' : 'text-muted')}>
          {passwordTooShort
            ? 'Mindestens 8 Zeichen.'
            : 'Mit Passwort reicht die Adresse allein nicht. Das Passwort getrennt weitergeben – es lässt sich später nicht anzeigen.'}
        </span>
      </div>
      {/* Nur wo Seiten oder Boards mitkommen: ganzes Projekt, Artefakt, Design */}
      {!/^(thread|doc):/.test(target) && (
      <label className="flex items-start gap-2 text-[13px] text-text2">
        <Checkbox checked={scripts} onChange={setScripts} label="Skripte ausführen" testId="link-scripts" />
        <span className="leading-snug">
          Skripte ausführen
          <span className="block text-[12px] text-muted">Seiten und Designs mit interaktiven Teilen laufen im Link wie in der App – ohne Netz. Live-Daten bleiben beim gezeigten Stand.</span>
        </span>
      </label>
      )}
      <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
        <Select label="Ablauf des Links" value={expiry} onChange={setExpiry} options={EXPIRY_SELECT} className="@[480px]:max-w-[240px]" />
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
              if (r.url) void navigator.clipboard.writeText(r.url).then(() => toast.success('Link angelegt und kopiert'))
              onChange()
            }
          }}
        >
          {busy ? <Spinner /> : <Link2 size={14} />} Link anlegen
        </Button>
      </div>
    </div>
  )
}

/** capture: erfasster Stand der Vorschau beim Aktualisieren (Live-Seiten; null = keiner) */
export function LinkRow({ l, onRefreshed, onDeleted, capture }: { l: ShareLink; onRefreshed: (l: ShareLink) => void; onDeleted: () => void; capture?: () => Promise<RenderedPage | null> }) {
  const call = useShareAct()
  const [busy, setBusy] = useState(false)
  const expired = expiryText(l.expiresAt) === 'Abgelaufen'
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-line2 p-3">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px]">
        <span className="text-text2">Stand vom {dateText(l.updatedAt)}</span>
        {(l.threadId || l.target) && <span className="text-muted">{linkScopeText(l)}</span>}
        <span className={cx(expired ? 'text-danger' : 'text-muted')}>{expiryText(l.expiresAt)}</span>
        {l.hasPassword && <span className="text-muted">Mit Passwort</span>}
        {l.follow && <span className="text-muted">Folgt der neuesten Version</span>}
      </span>
      {l.url ? (
        <input readOnly className={cx(inputCls, 'h-8 font-mono text-[12px]')} value={l.url} aria-label="Adresse des Links" onFocus={(e) => e.currentTarget.select()} />
      ) : (
        <span className="text-[12.5px] text-muted">Die Adresse kennt nur das Gerät, auf dem der Link angelegt wurde.</span>
      )}
      {expired ? (
        <span className="text-[12.5px] text-muted">Abgelaufen: Der Inhalt ist auf dem Server entfernt. Für einen neuen Stand einen neuen Link anlegen.</span>
      ) : (
        <ExpiryChange l={l} onChanged={onRefreshed} />
      )}
      <div className="flex flex-wrap gap-1">
        {l.url && (
          <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard.writeText(l.url ?? '').then(() => toast.success('Link kopiert'))}>
            <Copy size={13} /> Kopieren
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
              toast.success('Momentaufnahme aktualisiert – die Adresse bleibt gleich')
            }
          }}
        >
          <RefreshCw size={13} className={busy ? 'animate-spin' : undefined} /> Aktualisieren
        </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={async () => {
            const ok = await confirmDialog('Wer die Adresse hat, kann den Link danach nicht mehr öffnen.', { title: 'Link löschen?', confirmLabel: 'Löschen', danger: true })
            if (ok && (await call('share.linkDelete', l.id))) {
              toast.success('Link gelöscht')
              onDeleted()
            }
          }}
        >
          <Trash2 size={13} /> Löschen
        </Button>
      </div>
    </div>
  )
}

export const EXPIRY_SELECT = EXPIRY_OPTIONS.map((o) => ({ value: o.value, label: o.value === 'none' ? o.label : `Läuft nach ${o.days === 1 ? 'einem Tag' : `${o.days} Tagen`} ab` }))

/** Ablauf nachträglich ändern: neue Laufzeit ab jetzt oder ohne Ablauf */
function ExpiryChange({ l, onChanged }: { l: ShareLink; onChanged: (l: ShareLink) => void }) {
  const call = useShareAct()
  const [busy, setBusy] = useState(false)
  return (
    <div className="flex items-center gap-2">
      {/* Ohne Wert zeigt die Auswahl nur den Platzhalter – „Ablauf ändern …“ ist keine wählbare Option */}
      <Select<ExpiryChoice | ''>
        size="sm"
        label="Ablauf des Links ändern"
        value=""
        placeholder="Ablauf ändern …"
        disabled={busy}
        options={EXPIRY_SELECT}
        className="max-w-[240px]"
        onChange={async (v) => {
          if (v === '') return
          setBusy(true)
          const r = await call('share.linkSetExpiry', l.id, expiryDays(v))
          setBusy(false)
          if (r) {
            onChanged(r)
            toast.success(r.expiresAt ? `Ablauf geändert: ${expiryText(r.expiresAt)}` : 'Der Link läuft nicht mehr ab')
          }
        }}
      />
      {busy && <Spinner />}
    </div>
  )
}
