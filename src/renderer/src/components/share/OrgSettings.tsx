// Einstellungen → Organisation: eingehende Einladungen, anlegen, Name, Mitglieder (Rollen, Sicherheitscodes,
// „wartet auf Schlüssel“), einladen/zurückziehen, Teams, Projekte (zurück in privat), Richtlinien, Notfall-Zugang (24 Wörter), verlassen.
import { useState } from 'react'
import { Building2, CreditCard, FileDown, FolderLock, Hourglass, KeyRound, LogOut, Mail, Plus, Puzzle, Trash2, Users } from 'lucide-react'
import type { IncomingInvite, OrgDetail, OrgMember, OrgPolicies, OrgRecoveryPart, OrgRole } from '@shared/api/share'
import { HARNESS_IDS, HARNESS_LABELS, type HarnessId } from '@shared/types'
import { friendlyError, invoke, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { Checkbox, Radio, RadioGroup, Select, confirmDialog } from '../controls'
import { MenuButton, type MenuEntry } from '../Menu'
import { Button, IconButton, Spinner, Switch, inputCls } from '../ui'
import { WordCheck, WordGrid, WordsInput, cleanWords, wordsReady } from '../sync/RecoveryWords'
import { NeedsSetup, SafetyStatus, SettingsRow } from './parts'
import { onShareEvent, useShareAct, useSyncReady } from './shareApi'
import { ARTIFACT_POLICY_HINT, HARNESS_POLICY_HINT, LEAVE_ORG_BLOCKED, ORG_ROLE_LABELS, dateText, isOrgAdmin, moveErrorText } from './shareModel'

const INVITE_ROLES: OrgRole[] = ['member', 'admin']
const roleOptions = INVITE_ROLES.map((r) => ({ value: r, label: ORG_ROLE_LABELS[r] }))
/** Besitzer können die Rolle Besitzer weitergeben (Übergabe vor dem Verlassen) */
const ownerRoleOptions = [...roleOptions, { value: 'owner' as OrgRole, label: ORG_ROLE_LABELS.owner }]

export function OrgSettings() {
  const sync = useSyncReady()
  if (!sync.loaded) return <Spinner />
  return <div className="@container">{sync.ready ? <OrgBody /> : <NeedsSetup what="Eine Organisation" />}</div>
}

function OrgBody() {
  const list = useApi('org.list', [], onShareEvent)
  const invites = useApi('org.invites', [], onShareEvent)
  const [picked, setPicked] = useState<string | null>(null)
  const orgs = list.data ?? []
  const current = orgs.find((o) => o.id === picked) ?? orgs[0] ?? null
  if (list.error && !list.data) return <span className="text-[13.5px] text-text2">{list.error}</span>
  if (!list.data) return <Spinner />
  const reload = () => {
    list.reload()
    invites.reload()
  }
  return (
    <>
      {(invites.data ?? []).length > 0 && (
        <SettingsRow label="Einladungen" hint="Mit dem Annehmen bekommst du Zugriff auf die Projekte, die dir dort freigegeben werden.">
          <div className="flex flex-col">
            {invites.data?.map((inv) => (
              <IncomingRow key={inv.id} inv={inv} onAccepted={(id) => (setPicked(id), reload())} />
            ))}
          </div>
        </SettingsRow>
      )}
      {current ? (
        <>
          {orgs.length > 1 && (
            <SettingsRow label="Organisation">
              <Select label="Organisation wählen" value={current.id} onChange={setPicked} options={orgs.map((o) => ({ value: o.id, label: o.name, description: ORG_ROLE_LABELS[o.role] }))} className="max-w-[320px]" />
            </SettingsRow>
          )}
          <OrgDetailView key={current.id} orgId={current.id} onLeft={() => (setPicked(null), reload())} />
          <SettingsRow label="Weitere Organisation">
            <CreateOrg onCreated={(id) => (setPicked(id), reload())} />
          </SettingsRow>
        </>
      ) : (
        <SettingsRow label="Organisation" hint="Für Teams: gemeinsame Projekte, Rollen, Richtlinien und ein Notfall-Zugang.">
          <CreateOrg onCreated={(id) => (setPicked(id), reload())} />
        </SettingsRow>
      )}
    </>
  )
}

function IncomingRow({ inv, onAccepted }: { inv: IncomingInvite; onAccepted: (orgId: string) => void }) {
  const call = useShareAct()
  const [busy, setBusy] = useState(false)
  return (
    <div className="flex flex-col gap-2 border-b border-line-soft py-2 last:border-0 @[480px]:flex-row @[480px]:items-center">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[14px]">
          <Mail size={13} className="mr-1.5 inline text-muted" />
          {inv.orgName ?? `Einladung von ${inv.invitedBy}`}
        </span>
        <span className="text-[12.5px] leading-snug text-muted">
          {inv.orgName ? `${inv.invitedBy} lädt dich als „${ORG_ROLE_LABELS[inv.role]}“ ein` : `in eine Organisation, als „${ORG_ROLE_LABELS[inv.role]}“. Den Namen siehst du nach dem Annehmen`} · gültig bis{' '}
          {dateText(inv.expiresAt)}
        </span>
      </span>
      <Button
        size="sm"
        variant="primary"
        className="self-start @[480px]:self-auto"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          const r = await call('org.accept', inv.id)
          setBusy(false)
          if (r) {
            // Meist fehlt der Schlüssel noch: erst nach dem Code-Vergleich gibt ein Admin ihn frei
            toast.success(r.locked ? `Einladung angenommen. Sobald ${inv.invitedBy} deinen Sicherheitscode bestätigt hat, siehst du Name und Projekte.` : `Du bist jetzt in „${r.name}“`)
            onAccepted(r.id)
          }
        }}
      >
        {busy ? <Spinner /> : null} Annehmen
      </Button>
    </div>
  )
}

function CreateOrg({ onCreated }: { onCreated: (id: string) => void }) {
  const s = useStore()
  const call = useShareAct()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  // Ohne Abo-Stufe mit Organisationen (Free) erst gar kein Formular, das dann am Server scheitert;
  // ohne Abrechnung (eigener Server) bleibt es wie bisher
  const billing = useApi('billing.get', [], onShareEvent)
  if (billing.data?.limits.orgs === false) {
    return (
      <div className="flex flex-col items-start gap-2.5">
        <span className="text-[13.5px] text-text2">Organisationen gibt es ab der Stufe Team.</span>
        <Button size="sm" onClick={() => s.openSettings('billing')}>
          <CreditCard size={14} /> Zum Abo
        </Button>
      </div>
    )
  }
  return (
    <form
      className="flex gap-2"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        const r = await call('org.create', name.trim())
        setBusy(false)
        if (r) {
          setName('')
          toast.success(`„${r.name}“ angelegt`)
          onCreated(r.id)
        }
      }}
    >
      <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name der Organisation" aria-label="Name der Organisation" />
      <Button type="submit" disabled={busy || !name.trim()}>
        {busy ? <Spinner /> : <Building2 size={14} />} Anlegen
      </Button>
    </form>
  )
}

// ---------------------------------------------------------------- eine Organisation

function OrgDetailView({ orgId, onLeft }: { orgId: string; onLeft: () => void }) {
  const call = useShareAct()
  const org = useApi('org.get', [orgId], onShareEvent)
  if (org.error && !org.data) return <span className="text-[13.5px] text-text2">{org.error}</span>
  if (!org.data) return <Spinner />
  const o = org.data
  const admin = isOrgAdmin(o.role)
  const changed = () => org.reload()
  return (
    <>
      <SettingsRow label="Name" hint={`Deine Rolle: ${ORG_ROLE_LABELS[o.role]}`}>
        {admin ? <OrgName o={o} onChanged={changed} /> : <span className="text-[14px]">{o.name}</span>}
      </SettingsRow>
      {o.locked && <WaitingForKeys o={o} />}
      <SettingsRow label="Mitglieder" hint={o.seats.limit === null ? `${o.seats.used} ${o.seats.used === 1 ? 'Platz' : 'Plätze'} belegt` : `${o.seats.used} von ${o.seats.limit} Plätzen belegt`}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col">
            {o.members.map((m) => (
              <OrgMemberRow key={m.account} o={o} m={m} onChanged={changed} />
            ))}
          </div>
          {admin && <Invites o={o} onChanged={changed} />}
        </div>
      </SettingsRow>
      <SettingsRow label="Teams" hint="Teams bündeln Mitglieder; Projekte lassen sich einem Team zuordnen.">
        <Teams o={o} admin={admin} onChanged={changed} />
      </SettingsRow>
      <SettingsRow label="Projekte" hint="Alle Mitglieder (bzw. das Team) sehen diese Projekte. Hinzufügen geht am Projekt über „Teilen“.">
        <OrgProjects o={o} admin={admin} onChanged={changed} />
      </SettingsRow>
      <SettingsRow label="Richtlinien" hint="Gelten für alle Projekte der Organisation.">
        <Policies o={o} admin={admin} onChanged={changed} />
      </SettingsRow>
      {admin && (
        <SettingsRow label="Notfall-Zugang" hint="Falls alle Admin-Geräte verloren gehen: 24 Wörter, sicher verwahrt, z. B. im Tresor.">
          <Recovery o={o} onChanged={changed} />
        </SettingsRow>
      )}
      <SettingsRow label="Verlassen">
        <Button
          size="sm"
          variant="danger"
          onClick={async () => {
            const ok = await confirmDialog(`Du verlierst den Zugriff auf die Projekte von „${o.name}“. Was schon auf diesem Gerät liegt, bleibt hier. Neues siehst du nicht mehr.`, {
              title: 'Organisation verlassen?',
              confirmLabel: 'Verlassen',
              danger: true
            })
            if (ok && (await call('org.leave', o.id))) {
              toast.success(`„${o.name}“ verlassen`)
              onLeft()
            }
          }}
        >
          <LogOut size={13} /> Organisation verlassen
        </Button>
      </SettingsRow>
    </>
  )
}

/** Beigetreten, aber noch ohne Schlüssel: was jetzt zu tun ist */
function WaitingForKeys({ o }: { o: OrgDetail }) {
  const approver = o.members.find((m) => !m.self && !m.awaitingKeys && isOrgAdmin(m.role))
  return (
    <SettingsRow label="Zugriff">
      <div className="flex flex-col gap-1.5 rounded-xl border border-line2 bg-raised p-3.5 text-[13px] leading-relaxed text-text2">
        <span className="flex items-center gap-2 text-[14px] font-medium text-ink">
          <Hourglass size={14} className="text-warn" /> Noch kein Zugriff
        </span>
        <span>
          Du bist beigetreten. Damit niemand sich als du ausgeben kann, vergleicht {approver ? approver.email : 'ein Admin'} mit dir den Sicherheitscode – am besten am Telefon. Unten bei{' '}
          {approver ? approver.email : 'den Mitgliedern'} auf „Code nicht verglichen“ klicken, dann zeigt die App ihn.
        </span>
        <span>Sobald der Code dort bestätigt ist, erscheinen Name und Projekte der Organisation hier von selbst.</span>
      </div>
    </SettingsRow>
  )
}

function OrgProjects({ o, admin, onChanged }: { o: OrgDetail; admin: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  if (o.projects.length === 0) return <span className="text-[13px] text-muted">Noch keine Projekte in der Organisation.</span>
  const locked = !o.policies.allowExternalSharing
  return (
    <div className="flex flex-col">
      {admin && locked && <span className="pb-1 text-[12.5px] leading-relaxed text-muted">Zurück in privat geht erst, wenn „Teilen nach außen erlauben“ an ist.</span>}
      {o.projects.map((p) => {
        const team = o.teams.find((t) => t.id === p.teamId)
        return (
          <div key={p.id} className="flex items-center gap-2 border-b border-line-soft py-2 last:border-0">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[14px]">{p.name}</span>
              <span className="truncate text-[12.5px] text-muted">{team ? `Team „${team.name}“` : 'Ganze Organisation'}</span>
            </span>
            {admin && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null || locked}
                title={locked ? LEAVE_ORG_BLOCKED : undefined}
                onClick={async () => {
                  const ok = await confirmDialog(
                    `Danach haben nur noch deine eigenen Geräte Zugriff. Die anderen Mitglieder${team ? ` des Teams „${team.name}“` : ''} verlieren ihn; was sie schon gesehen haben, bleibt bei ihnen.`,
                    { title: `„${p.name}“ zurück in privat?`, confirmLabel: 'Zurück in privat' }
                  )
                  if (!ok) return
                  setBusy(p.id)
                  try {
                    await invoke('org.moveProject', p.id, null, null)
                    toast.success(`„${p.name}“ ist wieder privat`)
                    onChanged()
                  } catch (err) {
                    toast.error(moveErrorText(friendlyError(err)))
                  } finally {
                    setBusy(null)
                  }
                }}
              >
                {busy === p.id ? <Spinner /> : <FolderLock size={13} />} Zurück in privat
              </Button>
            )}
          </div>
        )
      })}
    </div>
  )
}

function OrgName({ o, onChanged }: { o: OrgDetail; onChanged: () => void }) {
  const call = useShareAct()
  const [name, setName] = useState(o.name)
  const dirty = name.trim() !== o.name && !!name.trim()
  return (
    <form
      className="flex gap-2"
      onSubmit={async (e) => {
        e.preventDefault()
        if ((await call('org.rename', o.id, name.trim())) !== undefined) {
          toast.success('Name gespeichert')
          onChanged()
        }
      }}
    >
      <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} aria-label="Name der Organisation" />
      {dirty && (
        <Button type="submit" variant="primary">
          Speichern
        </Button>
      )}
    </form>
  )
}

function OrgMemberRow({ o, m, onChanged }: { o: OrgDetail; m: OrgMember; onChanged: () => void }) {
  const call = useShareAct()
  const [busy, setBusy] = useState(false)
  // Eigentümer bleibt Eigentümer; Admins verwalten nur andere
  const editable = isOrgAdmin(o.role) && !m.self && m.role !== 'owner'
  return (
    <div className="flex flex-col gap-2 border-b border-line-soft py-2.5 last:border-0 @[480px]:flex-row @[480px]:items-start @[480px]:gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-[14px]">
          {m.email}
          {m.self && <span className="ml-2 text-[12px] text-muted">du</span>}
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {!m.self && <SafetyStatus code={m.safetyCode} verified={m.verified} onVerify={() => call('share.verify', m.account, m.safetyCode ?? '').then(onChanged)} />}
          {m.awaitingKeys && <span className="text-[12px] text-warn">Wartet auf Schlüssel</span>}
        </span>
      </div>
      <div className="flex flex-none items-center gap-1">
        {editable ? (
          <Select
            size="sm"
            label={`Rolle von ${m.email}`}
            value={m.role}
            options={o.role === 'owner' ? ownerRoleOptions : roleOptions}
            disabled={busy}
            onChange={async (role) => {
              setBusy(true)
              if (await call('org.setRole', o.id, m.account, role)) onChanged()
              setBusy(false)
            }}
          />
        ) : (
          <span className="px-2 text-[13px] text-text2">{ORG_ROLE_LABELS[m.role]}</span>
        )}
        {editable && (
          <IconButton
            label={`${m.email} entfernen`}
            disabled={busy}
            onClick={async () => {
              const ok = await confirmDialog(
                <>
                  <strong>{m.email}</strong> verliert den Zugriff auf alle Projekte der Organisation und wird aus allen Teams entfernt. Was die Person schon gesehen hat, bleibt bei ihr. Neues
                  sieht sie nicht mehr.
                </>,
                { title: 'Mitglied entfernen?', confirmLabel: 'Entfernen', danger: true }
              )
              if (!ok) return
              setBusy(true)
              if (await call('org.removeMember', o.id, m.account)) onChanged()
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

function Invites({ o, onChanged }: { o: OrgDetail; onChanged: () => void }) {
  const call = useShareAct()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<OrgRole>('member')
  const [busy, setBusy] = useState(false)
  return (
    <div className="flex flex-col gap-2">
      <form
        className="flex flex-col gap-2 @[480px]:flex-row"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          const r = await call('org.invite', o.id, email.trim(), role)
          setBusy(false)
          if (r) {
            toast.success(`Einladung an ${email.trim()} verschickt`)
            setEmail('')
            onChanged()
          }
        }}
      >
        <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" aria-label="E-Mail-Adresse für die Einladung" />
        <div className="flex gap-2">
          <Select label="Rolle der Einladung" value={role} onChange={setRole} options={roleOptions} className="w-[150px]" />
          <Button type="submit" disabled={busy || !email.includes('@')}>
            {busy ? <Spinner /> : <Plus size={14} />} Einladen
          </Button>
        </div>
      </form>
      {o.invites.length > 0 && (
        <div className="flex flex-col">
          <span className="text-[12.5px] font-medium text-muted">Offene Einladungen</span>
          {o.invites.map((inv) => (
            <div key={inv.id} className="flex items-center gap-2 border-b border-line-soft py-1.5 last:border-0">
              <span className="flex min-w-0 flex-1 flex-col text-[13.5px]">
                <span className="truncate">{inv.email}</span>
                <span className="text-[12px] text-muted">
                  {ORG_ROLE_LABELS[inv.role]} · noch nicht angenommen · gültig bis {dateText(inv.expiresAt)}
                </span>
              </span>
              <Button size="sm" variant="ghost" onClick={async () => (await call('org.cancelInvite', o.id, inv.id)) && onChanged()}>
                Zurückziehen
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Teams({ o, admin, onChanged }: { o: OrgDetail; admin: boolean; onChanged: () => void }) {
  const call = useShareAct()
  const [name, setName] = useState('')
  return (
    <div className="flex flex-col gap-3">
      {o.teams.length === 0 && <span className="text-[13px] text-muted">Noch keine Teams.</span>}
      {o.teams.length > 0 && (
        <div className="flex flex-col">
          {o.teams.map((t) => {
            const inTeam = new Set(t.members.map((m) => m.account))
            const items = (): MenuEntry[] => [
              { kind: 'label', label: 'Mitglieder im Team' },
              ...o.members.map(
                (m): MenuEntry => ({
                  label: m.email,
                  checked: inTeam.has(m.account),
                  keepOpen: true,
                  onSelect: () => void call('org.setTeamMember', o.id, t.id, m.account, !inTeam.has(m.account)).then((r) => r && onChanged())
                })
              )
            ]
            const teamProjects = o.projects.filter((p) => p.teamId === t.id)
            return (
              <div key={t.id} className="flex items-start gap-2 border-b border-line-soft py-2 last:border-0">
                <Users size={15} className="mt-0.5 flex-none text-muted" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[14px]">{t.name}</span>
                  <span className="truncate text-[12.5px] text-muted">
                    {t.members.length === 0 ? 'Noch niemand' : t.members.map((m) => m.email).join(', ')}
                    {teamProjects.length > 0 && ` · ${teamProjects.length} ${teamProjects.length === 1 ? 'Projekt' : 'Projekte'}`}
                  </span>
                </span>
                {admin && (
                  <>
                    <MenuButton label={`Mitglieder von ${t.name}`} items={items} placement="bottom-end" width={280} className="flex h-[30px] items-center rounded-lg px-2.5 text-[13px] text-text2 hover:bg-hover hover:text-ink">
                      Mitglieder
                    </MenuButton>
                    <IconButton
                      label={`Team ${t.name} löschen`}
                      onClick={async () => {
                        const ok = await confirmDialog('Die Mitglieder bleiben in der Organisation.', {
                          title: `Team „${t.name}“ löschen?`,
                          confirmLabel: 'Löschen',
                          danger: true
                        })
                        if (ok && (await call('org.deleteTeam', o.id, t.id))) onChanged()
                      }}
                    >
                      <Trash2 size={14} />
                    </IconButton>
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
      {admin && (
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            if (await call('org.createTeam', o.id, name.trim())) {
              setName('')
              onChanged()
            }
          }}
        >
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name des Teams" aria-label="Name des Teams" />
          <Button type="submit" disabled={!name.trim()}>
            <Plus size={14} /> Team anlegen
          </Button>
        </form>
      )}
    </div>
  )
}

const POLICY_LABELS: { key: Exclude<keyof OrgPolicies, 'allowedHarnesses' | 'artifactConnectors'>; label: string; hint: string }[] = [
  { key: 'requireSafetyCode', label: 'Sicherheitscode Pflicht', hint: 'Neue Mitglieder bekommen Schlüssel erst, wenn ihr Code verglichen wurde.' },
  { key: 'allowLinks', label: 'Lese-Links erlauben', hint: 'Momentaufnahmen, die jeder mit der Adresse lesen kann.' },
  { key: 'allowExternalSharing', label: 'Teilen nach außen erlauben', hint: 'Projekte auch mit Personen außerhalb der Organisation teilen.' }
]

function Policies({ o, admin, onChanged }: { o: OrgDetail; admin: boolean; onChanged: () => void }) {
  const call = useShareAct()
  const [busy, setBusy] = useState(false)
  return (
    <div className="flex flex-col">
      {POLICY_LABELS.map((p) => (
        <div key={p.key} className="flex items-start gap-3 border-b border-line-soft py-2 last:border-0">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-[14px]">{p.label}</span>
            <span className="text-[12.5px] leading-snug text-muted">{p.hint}</span>
          </span>
          <Switch
            checked={o.policies[p.key]}
            label={p.label}
            disabled={!admin || busy}
            onChange={async (on) => {
              setBusy(true)
              if (await call('org.setPolicies', o.id, { ...o.policies, [p.key]: on })) onChanged()
              setBusy(false)
            }}
          />
        </div>
      ))}
      <AllowedHarnesses o={o} admin={admin} busy={busy} setBusy={setBusy} onChanged={onChanged} />
      <ArtifactConnectors o={o} admin={admin} busy={busy} setBusy={setBusy} onChanged={onChanged} />
    </div>
  )
}

const ARTIFACT_MODES: [OrgPolicies['artifactConnectors']['mode'], string][] = [
  ['off', 'Aus – Live-Seiten nutzen keine Connectors'],
  ['read', 'Nur lesen'],
  ['on', 'Lesen und ändern (jede Änderung wird vorher bestätigt)'],
  ['auto', 'Lesen und ändern ohne Nachfrage (einmal je Seite zustimmen)']
]

/** Richtlinie „Artefakt-Connectors“: aus / nur lesend (Standard) / an / ohne Nachfrage, dazu optional erlaubte Connector-Adressen */
function ArtifactConnectors({ o, admin, busy, setBusy, onChanged }: { o: OrgDetail; admin: boolean; busy: boolean; setBusy: (b: boolean) => void; onChanged: () => void }) {
  const call = useShareAct()
  const p = o.policies.artifactConnectors
  const [draft, setDraft] = useState('')
  const save = async (next: OrgPolicies['artifactConnectors']) => {
    setBusy(true)
    const ok = await call('org.setPolicies', o.id, { ...o.policies, artifactConnectors: next })
    setBusy(false)
    if (ok) onChanged()
    return !!ok
  }
  const disabled = !admin || busy
  const hosts = p.hosts ?? []
  return (
    <div className="flex flex-col gap-2 border-t border-line-soft py-2">
      <span className="flex min-w-0 flex-col">
        <span className="text-[14px]">Connectors in Live-Seiten</span>
        <span className="text-[12.5px] leading-snug text-muted">{ARTIFACT_POLICY_HINT}</span>
      </span>
      <RadioGroup label="Connectors in Live-Seiten" className="flex flex-col gap-1.5">
        {ARTIFACT_MODES.map(([id, label]) => (
          <label key={id} className={cx('flex items-center gap-2 text-[13.5px]', disabled ? 'text-muted' : 'cursor-pointer')}>
            <Radio checked={p.mode === id} onSelect={() => !disabled && void save({ ...p, mode: id })} label={label} />
            {label}
          </label>
        ))}
      </RadioGroup>
      {p.mode === 'auto' && (
        <span className="text-[12.5px] leading-snug text-muted">
          Ändern ohne Nachfrage gilt nur, wenn ein Mitglied es auch in seinen Einstellungen unter Live-Seiten erlaubt und beim Zustimmen zu einer Seite ausdrücklich ankreuzt. Jeder Aufruf steht im Protokoll der Seite.
        </span>
      )}
      {p.mode !== 'off' && (
        <>
          <div className="flex items-start gap-3 pt-1">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[14px]">Alle Connectors erlaubt</span>
              <span className="text-[12.5px] leading-snug text-muted">Aus: nur Connectors mit diesen Adressen. Lokale Connectors (Programme auf dem Gerät) sind dann nicht erlaubt.</span>
            </span>
            <Switch checked={p.hosts === null} label="Alle Connectors erlaubt" disabled={disabled || (p.hosts === null && !draft.trim())} onChange={(on) => void (on ? save({ ...p, hosts: null }) : save({ ...p, hosts: [draft.trim().toLowerCase()] }).then((ok) => ok && setDraft('')))} />
          </div>
          {p.hosts !== null && (
            <div className="flex flex-col gap-1">
              {hosts.map((h) => (
                <div key={h} className="flex items-center gap-2 text-[13.5px]">
                  <span className="min-w-0 flex-1 truncate">{h}</span>
                  {hosts.length > 1 && (
                    <IconButton label={`${h} entfernen`} disabled={disabled} onClick={() => void save({ ...p, hosts: hosts.filter((x) => x !== h) })}>
                      <Trash2 size={14} />
                    </IconButton>
                  )}
                </div>
              ))}
            </div>
          )}
          {admin && (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                const h = draft.trim().toLowerCase()
                if (!h) return
                void save({ ...p, hosts: [...new Set([...(p.hosts ?? []), h])] }).then((ok) => ok && setDraft(''))
              }}
            >
              <input className={cx(inputCls, 'flex-1')} placeholder="mcp.example.com oder *.example.com" value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)} aria-label="Connector-Adresse" />
              <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
                {p.hosts === null ? 'Nur diese erlauben' : 'Hinzufügen'}
              </Button>
            </form>
          )}
        </>
      )}
    </div>
  )
}

/** Richtlinie „Erlaubte Harnesses“: Standard alle; sonst nur die angehakten (mindestens eine) */
function AllowedHarnesses({ o, admin, busy, setBusy, onChanged }: { o: OrgDetail; admin: boolean; busy: boolean; setBusy: (b: boolean) => void; onChanged: () => void }) {
  const call = useShareAct()
  const list = o.policies.allowedHarnesses
  const save = async (next: HarnessId[] | null) => {
    setBusy(true)
    if (await call('org.setPolicies', o.id, { ...o.policies, allowedHarnesses: next })) onChanged()
    setBusy(false)
  }
  const disabled = !admin || busy
  return (
    <div className="flex flex-col gap-2 py-2">
      <div className="flex items-start gap-3">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[14px]">Alle Harnesses erlaubt</span>
          <span className="text-[12.5px] leading-snug text-muted">{HARNESS_POLICY_HINT}</span>
        </span>
        <Switch checked={list === null} label="Alle Harnesses erlaubt" disabled={disabled} onChange={(on) => void save(on ? null : [...HARNESS_IDS])} />
      </div>
      {list !== null && (
        <div className="flex flex-col gap-1.5 pl-0.5" role="group" aria-label="Erlaubte Harnesses">
          {HARNESS_IDS.map((h) => {
            const on = list.includes(h)
            const last = on && list.length === 1
            return (
              <label key={h} className={cx('flex items-center gap-2 text-[13.5px]', disabled || last ? 'text-muted' : 'cursor-pointer')} title={last ? 'Mindestens eine Harness muss erlaubt bleiben' : undefined}>
                <Checkbox
                  checked={on}
                  label={HARNESS_LABELS[h]}
                  disabled={disabled || last}
                  onChange={(v) => void save(v ? HARNESS_IDS.filter((x) => x === h || list.includes(x)) : list.filter((x) => x !== h))}
                />
                {HARNESS_LABELS[h]}
              </label>
            )
          })}
        </div>
      )}
    </div>
  )
}

type RecoveryView =
  | { kind: 'idle' }
  | { kind: 'words'; words: string[] }
  | { kind: 'parts'; words: string[]; parts: OrgRecoveryPart[] }
  | { kind: 'check'; back: RecoveryView; part: number | null }
  | { kind: 'restore' }
  | { kind: 'restored'; words: string[]; regained: { spaces: number; projects: number } }

const PART_COUNT = 3

function Recovery({ o, onChanged }: { o: OrgDetail; onChanged: () => void }) {
  const call = useShareAct()
  const [view, setView] = useState<RecoveryView>({ kind: 'idle' })
  const savePdf = async (part: number | null) => {
    if (await call('org.saveRecoveryPdf', o.id, part)) toast.success('Kit gesichert – am besten ausdrucken und die Datei danach löschen')
  }
  const start = async () => {
    if (o.hasRecovery) {
      const ok = await confirmDialog('Die bisherigen 24 Wörter und alle Teile davon gelten danach nicht mehr. Vernichte die alten Abschriften, sobald die neuen sicher verwahrt sind.', {
        title: 'Notfall-Zugang neu einrichten?',
        confirmLabel: 'Neu einrichten'
      })
      if (!ok) return
    }
    const r = await call('org.createRecovery', o.id)
    if (r) setView({ kind: 'words', words: r.words })
  }

  if (view.kind === 'idle')
    return (
      <div className="flex flex-col items-start gap-2">
        <span className={cx('text-[13.5px]', o.hasRecovery ? (o.recoveryProblem ? 'text-text2' : 'text-ok') : 'text-text2')}>{o.hasRecovery ? 'Eingerichtet.' : 'Noch nicht eingerichtet.'}</span>
        {o.recoveryProblem && <p className="rounded-lg bg-danger-bg px-3 py-2 text-[12.5px] leading-relaxed text-danger">{o.recoveryProblem}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={o.hasRecovery ? 'secondary' : 'primary'} onClick={() => void start()}>
            <KeyRound size={13} /> {o.hasRecovery ? 'Neu einrichten' : 'Notfall-Zugang einrichten'}
          </Button>
          {o.hasRecovery && (
            <Button size="sm" variant="ghost" onClick={() => setView({ kind: 'restore' })}>
              <Puzzle size={13} /> Zugriff wiederherstellen
            </Button>
          )}
        </div>
      </div>
    )

  if (view.kind === 'check')
    return (
      <WordCheck
        prompt={view.part === null ? undefined : `Zur Kontrolle aus Teil ${view.part + 1}: Welche Wörter stehen an diesen Stellen?`}
        onBack={() => setView(view.back)}
        onConfirm={async (check) => {
          const r = await call('org.confirmRecovery', o.id, check, view.part)
          if (r) {
            toast.success('Notfall-Zugang eingerichtet')
            setView({ kind: 'idle' })
            onChanged()
          }
          return !!r
        }}
      />
    )

  if (view.kind === 'restore')
    return (
      <RestoreFromParts
        o={o}
        onDone={(r) => {
          setView({ kind: 'restored', words: r.words, regained: r.regained })
          onChanged()
        }}
        onBack={() => setView({ kind: 'idle' })}
      />
    )

  if (view.kind === 'restored')
    return (
      <div className="flex flex-col gap-3">
        <span className="text-[13.5px] font-medium text-ok">Zugriff wiederhergestellt.</span>
        <ul className="list-disc pl-5 text-[13px] leading-relaxed text-text2">
          <li>
            Dein Konto hat wieder die Schlüssel der Organisation{view.regained.spaces > 1 ? ` (samt ${view.regained.spaces - 1} ${view.regained.spaces === 2 ? 'Team' : 'Teams'})` : ''}.
            {view.regained.projects === 1 ? ' Ein Projekt ist wieder lesbar und wird abgeglichen.' : view.regained.projects > 1 ? ` ${view.regained.projects} Projekte sind wieder lesbar und werden abgeglichen.` : ''}
          </li>
          <li>Wartende Mitglieder bekommen ihre Schlüssel jetzt von diesem Gerät (bei bestätigtem Sicherheitscode).</li>
          <li>Du kannst wieder Mitglieder entfernen, Teams anlegen und Schlüssel wechseln.</li>
        </ul>
        <span className="text-[13px] text-text2">Zur Kontrolle die 24 Notfall-Wörter (bei Teilen daraus zusammengesetzt):</span>
        <WordGrid words={view.words} />
        <p className="rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          Die Wörter werden nirgends gespeichert. Wer sie hat, kommt an alle Projekte der Organisation. Waren Wörter oder Teile in falschen Händen, richte der Besitzer den Notfall-Zugang neu ein.
        </p>
        <Button className="self-start" onClick={() => setView({ kind: 'idle' })}>
          Fertig
        </Button>
      </div>
    )

  if (view.kind === 'parts')
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] leading-relaxed text-text2">
          Der Notfall-Zugang ist jetzt in {PART_COUNT} Teile aufgeteilt. Gib jeden Teil einer anderen Person, z. B. drei Admins. <strong>Zwei beliebige Teile genügen</strong> zum Wiederherstellen, ein einzelner verrät nichts. Die Kennziffer gehört zu den Wörtern.
        </p>
        {view.parts.map((p, i) => (
          <div key={p.tag} className="flex flex-col gap-2 rounded-xl border border-line2 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13.5px] font-medium">
                Teil {i + 1} von {PART_COUNT} · Kennziffer <span className="font-mono">{p.tag}</span>
              </span>
              <Button size="sm" onClick={() => void savePdf(i)}>
                <FileDown size={13} /> Als PDF sichern
              </Button>
            </div>
            <WordGrid words={p.words} />
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => setView({ kind: 'check', back: view, part: Math.floor(Math.random() * PART_COUNT) })}>
            Alle Teile sind verteilt
          </Button>
          <Button variant="ghost" onClick={() => setView({ kind: 'words', words: view.words })}>
            Doch als 24 Wörter verwahren
          </Button>
        </div>
      </div>
    )

  return (
    <div className="flex flex-col gap-3">
      <WordGrid words={view.words} />
      <p className="rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
        Die Wörter werden genau einmal angezeigt und nirgends gespeichert. Wer sie hat, kommt an alle Projekte der Organisation – verwahre sie wie einen Generalschlüssel.
        Damit niemand allein den Generalschlüssel hat, lassen sie sich auch in {PART_COUNT} Teile aufteilen, von denen 2 genügen.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => setView({ kind: 'check', back: view, part: null })}>
          Ich habe sie aufgeschrieben
        </Button>
        <Button onClick={() => void savePdf(null)}>
          <FileDown size={13} /> Als PDF sichern
        </Button>
        <Button
          onClick={async () => {
            const r = await call('org.splitRecovery', o.id)
            if (r) setView({ kind: 'parts', words: view.words, parts: r.parts })
          }}
        >
          <Puzzle size={13} /> In {PART_COUNT} Teile aufteilen (2 genügen)
        </Button>
      </div>
    </div>
  )
}

function RestoreFromParts({ o, onDone, onBack }: { o: OrgDetail; onDone: (r: { words: string[]; regained: { spaces: number; projects: number } }) => void; onBack: () => void }) {
  const call = useShareAct()
  const [mode, setMode] = useState<'parts' | 'words'>('parts')
  const [parts, setParts] = useState([
    { tag: '', words: '' },
    { tag: '', words: '' }
  ])
  const [whole, setWhole] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (i: number, p: Partial<{ tag: string; words: string }>) => setParts(parts.map((x, j) => (j === i ? { ...x, ...p } : x)))
  const ready = mode === 'words' ? wordsReady(whole) : parts.every((p) => /^\d{1,3}$/.test(p.tag.trim()) && wordsReady(p.words))
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        const r =
          mode === 'words'
            ? await call('org.restoreRecoveryWords', o.id, cleanWords(whole))
            : await call('org.restoreRecovery', o.id, parts.map((p) => ({ tag: Number(p.tag.trim()), words: cleanWords(p.words) })))
        setBusy(false)
        if (r) {
          setParts(parts.map(() => ({ tag: '', words: '' })))
          setWhole('')
          onDone(r)
        }
      }}
    >
      <span className="text-[13.5px] leading-relaxed text-text2">
        Danach hat dein Konto wieder die Schlüssel der Organisation, auch wenn kein anderes Admin-Gerät mehr da ist. Was liegt dir vor?
      </span>
      <RadioGroup label="Art des Notfall-Zugangs" className="flex flex-col gap-1.5">
        {(
          [
            ['parts', `Zwei der ${PART_COUNT} Teile (je Kennziffer und 24 Wörter)`],
            ['words', 'Die 24 Notfall-Wörter am Stück (nicht aufgeteilt)']
          ] as const
        ).map(([id, label]) => (
          <label key={id} className="flex cursor-pointer items-center gap-2 text-[13.5px]">
            <Radio checked={mode === id} onSelect={() => setMode(id)} label={label} />
            {label}
          </label>
        ))}
      </RadioGroup>
      {mode === 'words' ? (
        <WordsInput value={whole} onChange={setWhole} label="Die 24 Notfall-Wörter" />
      ) : (
        parts.map((p, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-xl border border-line2 p-3">
            <label className="flex items-center gap-2 text-[13px]">
              <span className="whitespace-nowrap font-medium">Teil {i + 1} · Kennziffer</span>
              <input className={cx(inputCls, 'w-[90px] font-mono')} inputMode="numeric" value={p.tag} onChange={(e) => set(i, { tag: e.target.value })} aria-label={`Kennziffer von Teil ${i + 1}`} autoComplete="off" />
            </label>
            <WordsInput value={p.words} onChange={(words) => set(i, { words })} label={`Wörter von Teil ${i + 1}`} />
          </div>
        ))
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || !ready}>
          {busy ? <Spinner /> : mode === 'words' ? <KeyRound size={14} /> : <Puzzle size={14} />} Wiederherstellen
        </Button>
        <Button type="button" variant="ghost" onClick={onBack}>
          Zurück
        </Button>
      </div>
    </form>
  )
}
