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
import { t, tn } from '@shared/i18n'

const INVITE_ROLES: OrgRole[] = ['member', 'admin']
const roleOptions = () => INVITE_ROLES.map((r) => ({ value: r, label: ORG_ROLE_LABELS[r] }))
/** Besitzer können die Rolle Besitzer weitergeben (Übergabe vor dem Verlassen) */
const ownerRoleOptions = () => [...roleOptions(), { value: 'owner' as OrgRole, label: ORG_ROLE_LABELS.owner }]

export function OrgSettings() {
  const sync = useSyncReady()
  if (!sync.loaded) return <Spinner />
  return <div className="@container">{sync.ready ? <OrgBody /> : <NeedsSetup what={t('An organization')} />}</div>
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
        <SettingsRow label={t('Invitations')} hint={t('Once you accept, you get access to the projects shared with you there.')}>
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
            <SettingsRow label={t('Organization')}>
              <Select label={t('Choose organization')} value={current.id} onChange={setPicked} options={orgs.map((o) => ({ value: o.id, label: o.name, description: ORG_ROLE_LABELS[o.role] }))} className="max-w-[320px]" />
            </SettingsRow>
          )}
          <OrgDetailView key={current.id} orgId={current.id} onLeft={() => (setPicked(null), reload())} />
          <SettingsRow label={t('Another organization')}>
            <CreateOrg onCreated={(id) => (setPicked(id), reload())} />
          </SettingsRow>
        </>
      ) : (
        <SettingsRow label={t('Organization')} hint={t('For teams: shared projects, roles, policies and emergency access.')}>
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
          {inv.orgName ?? t('Invitation from {name}', { name: inv.invitedBy })}
        </span>
        <span className="text-[12.5px] leading-snug text-muted">
          {inv.orgName
            ? t('{name} invites you as “{role}”', { name: inv.invitedBy, role: ORG_ROLE_LABELS[inv.role] })
            : t('to an organization, as “{role}”. You’ll see the name after accepting', { role: ORG_ROLE_LABELS[inv.role] })}{' '}
          · {t('valid until {date}', { date: dateText(inv.expiresAt) })}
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
            toast.success(
              r.locked
                ? t('Invitation accepted. As soon as {name} has confirmed your safety code, you’ll see the name and projects.', { name: inv.invitedBy })
                : t('You are now in “{name}”', { name: r.name })
            )
            onAccepted(r.id)
          }
        }}
      >
        {busy ? <Spinner /> : null} {t('Accept')}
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
        <span className="text-[13.5px] text-text2">{t('Organizations are available from the Team plan.')}</span>
        <Button size="sm" onClick={() => s.openSettings('billing')}>
          <CreditCard size={14} /> {t('Go to plan')}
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
          toast.success(t('“{name}” created', { name: r.name }))
          onCreated(r.id)
        }
      }}
    >
      <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('Organization name')} aria-label={t('Organization name')} />
      <Button type="submit" disabled={busy || !name.trim()}>
        {busy ? <Spinner /> : <Building2 size={14} />} {t('Create', undefined, 'new')}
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
      <SettingsRow label={t('Name')} hint={t('Your role: {role}', { role: ORG_ROLE_LABELS[o.role] })}>
        {admin ? <OrgName o={o} onChanged={changed} /> : <span className="text-[14px]">{o.name}</span>}
      </SettingsRow>
      {o.locked && <WaitingForKeys o={o} />}
      <SettingsRow
        label={t('Members')}
        hint={o.seats.limit === null ? tn(o.seats.used, '1 seat taken', '{count} seats taken') : t('{used} of {limit} seats taken', { used: o.seats.used, limit: o.seats.limit })}
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-col">
            {o.members.map((m) => (
              <OrgMemberRow key={m.account} o={o} m={m} onChanged={changed} />
            ))}
          </div>
          {admin && <Invites o={o} onChanged={changed} />}
        </div>
      </SettingsRow>
      <SettingsRow label={t('Teams')} hint={t('Teams group members; projects can be assigned to a team.')}>
        <Teams o={o} admin={admin} onChanged={changed} />
      </SettingsRow>
      <SettingsRow label={t('Projects')} hint={t('All members (or the team) see these projects. Add one from the project via “Share”.')}>
        <OrgProjects o={o} admin={admin} onChanged={changed} />
      </SettingsRow>
      <SettingsRow label={t('Policies')} hint={t('Apply to all projects of the organization.')}>
        <Policies o={o} admin={admin} onChanged={changed} />
      </SettingsRow>
      {admin && (
        <SettingsRow label={t('Emergency access')} hint={t('In case all admin devices are lost: 24 words, kept safe, e.g. in a safe.')}>
          <Recovery o={o} onChanged={changed} />
        </SettingsRow>
      )}
      <SettingsRow label={t('Leave')}>
        <Button
          size="sm"
          variant="danger"
          onClick={async () => {
            const ok = await confirmDialog(t('You lose access to the projects of “{name}”. Whatever is already on this device stays here. You won’t see anything new.', { name: o.name }), {
              title: t('Leave organization?'),
              confirmLabel: t('Leave'),
              danger: true
            })
            if (ok && (await call('org.leave', o.id))) {
              toast.success(t('Left “{name}”', { name: o.name }))
              onLeft()
            }
          }}
        >
          <LogOut size={13} /> {t('Leave organization')}
        </Button>
      </SettingsRow>
    </>
  )
}

/** Beigetreten, aber noch ohne Schlüssel: was jetzt zu tun ist */
function WaitingForKeys({ o }: { o: OrgDetail }) {
  const approver = o.members.find((m) => !m.self && !m.awaitingKeys && isOrgAdmin(m.role))
  return (
    <SettingsRow label={t('Access')}>
      <div className="flex flex-col gap-1.5 rounded-xl border border-line2 bg-raised p-3.5 text-[13px] leading-relaxed text-text2">
        <span className="flex items-center gap-2 text-[14px] font-medium text-ink">
          <Hourglass size={14} className="text-warn" /> {t('No access yet')}
        </span>
        <span>
          {t('You have joined. So nobody can pretend to be you, {admin} compares the safety code with you – ideally on the phone. Click “Code not compared” below at {where}, then the app shows it.', {
            admin: approver ? approver.email : t('an admin'),
            where: approver ? approver.email : t('the members')
          })}
        </span>
        <span>{t('As soon as the code is confirmed there, the organization’s name and projects appear here by themselves.')}</span>
      </div>
    </SettingsRow>
  )
}

function OrgProjects({ o, admin, onChanged }: { o: OrgDetail; admin: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  if (o.projects.length === 0) return <span className="text-[13px] text-muted">{t('No projects in the organization yet.')}</span>
  const locked = !o.policies.allowExternalSharing
  return (
    <div className="flex flex-col">
      {admin && locked && <span className="pb-1 text-[12.5px] leading-relaxed text-muted">{t('Moving back to private only works once “Allow sharing outside” is on.')}</span>}
      {o.projects.map((p) => {
        const team = o.teams.find((tm) => tm.id === p.teamId)
        return (
          <div key={p.id} className="flex items-center gap-2 border-b border-line-soft py-2 last:border-0">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[14px]">{p.name}</span>
              <span className="truncate text-[12.5px] text-muted">{team ? t('Team “{name}”', { name: team.name }) : t('Whole organization')}</span>
            </span>
            {admin && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null || locked}
                title={locked ? t(LEAVE_ORG_BLOCKED) : undefined}
                onClick={async () => {
                  const ok = await confirmDialog(
                    team
                      ? t('Afterwards only your own devices have access. The other members of the team “{team}” lose it; what they have already seen stays with them.', { team: team.name })
                      : t('Afterwards only your own devices have access. The other members lose it; what they have already seen stays with them.'),
                    { title: t('Move “{name}” back to private?', { name: p.name }), confirmLabel: t('Back to private') }
                  )
                  if (!ok) return
                  setBusy(p.id)
                  try {
                    await invoke('org.moveProject', p.id, null, null)
                    toast.success(t('“{name}” is private again', { name: p.name }))
                    onChanged()
                  } catch (err) {
                    toast.error(moveErrorText(friendlyError(err)))
                  } finally {
                    setBusy(null)
                  }
                }}
              >
                {busy === p.id ? <Spinner /> : <FolderLock size={13} />} {t('Back to private')}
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
          toast.success(t('Name saved'))
          onChanged()
        }
      }}
    >
      <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} aria-label={t('Organization name')} />
      {dirty && (
        <Button type="submit" variant="primary">
          {t('Save')}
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
          {m.self && <span className="ml-2 text-[12px] text-muted">{t('you')}</span>}
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {!m.self && <SafetyStatus code={m.safetyCode} verified={m.verified} onVerify={() => call('share.verify', m.account, m.safetyCode ?? '').then(onChanged)} />}
          {m.awaitingKeys && <span className="text-[12px] text-warn">{t('Waiting for keys')}</span>}
        </span>
      </div>
      <div className="flex flex-none items-center gap-1">
        {editable ? (
          <Select
            size="sm"
            label={t('Role of {name}', { name: m.email })}
            value={m.role}
            options={o.role === 'owner' ? ownerRoleOptions() : roleOptions()}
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
            label={t('Remove {name}', { name: m.email })}
            disabled={busy}
            onClick={async () => {
              const [before, after] = t(
                '{email} loses access to all projects of the organization and is removed from all teams. What the person has already seen stays with them. They will not see anything new.'
              ).split('{email}')
              const ok = await confirmDialog(
                <>
                  {before}
                  <strong>{m.email}</strong>
                  {after}
                </>,
                { title: t('Remove member?'), confirmLabel: t('Remove'), danger: true }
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
            toast.success(t('Invitation sent to {email}', { email: email.trim() }))
            setEmail('')
            onChanged()
          }
        }}
      >
        <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" aria-label={t('Email address for the invitation')} />
        <div className="flex gap-2">
          <Select label={t('Invitation role')} value={role} onChange={setRole} options={roleOptions()} className="w-[150px]" />
          <Button type="submit" disabled={busy || !email.includes('@')}>
            {busy ? <Spinner /> : <Plus size={14} />} {t('Invite')}
          </Button>
        </div>
      </form>
      {o.invites.length > 0 && (
        <div className="flex flex-col">
          <span className="text-[12.5px] font-medium text-muted">{t('Pending invitations')}</span>
          {o.invites.map((inv) => (
            <div key={inv.id} className="flex items-center gap-2 border-b border-line-soft py-1.5 last:border-0">
              <span className="flex min-w-0 flex-1 flex-col text-[13.5px]">
                <span className="truncate">{inv.email}</span>
                <span className="text-[12px] text-muted">
                  {ORG_ROLE_LABELS[inv.role]} · {t('not accepted yet')} · {t('valid until {date}', { date: dateText(inv.expiresAt) })}
                </span>
              </span>
              <Button size="sm" variant="ghost" onClick={async () => (await call('org.cancelInvite', o.id, inv.id)) && onChanged()}>
                {t('Withdraw', undefined, 'invite')}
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
      {o.teams.length === 0 && <span className="text-[13px] text-muted">{t('No teams yet.')}</span>}
      {o.teams.length > 0 && (
        <div className="flex flex-col">
          {o.teams.map((team) => {
            const inTeam = new Set(team.members.map((m) => m.account))
            const items = (): MenuEntry[] => [
              { kind: 'label', label: t('Members in the team') },
              ...o.members.map(
                (m): MenuEntry => ({
                  label: m.email,
                  checked: inTeam.has(m.account),
                  keepOpen: true,
                  onSelect: () => void call('org.setTeamMember', o.id, team.id, m.account, !inTeam.has(m.account)).then((r) => r && onChanged())
                })
              )
            ]
            const teamProjects = o.projects.filter((p) => p.teamId === team.id)
            return (
              <div key={team.id} className="flex items-start gap-2 border-b border-line-soft py-2 last:border-0">
                <Users size={15} className="mt-0.5 flex-none text-muted" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[14px]">{team.name}</span>
                  <span className="truncate text-[12.5px] text-muted">
                    {team.members.length === 0 ? t('Nobody yet') : team.members.map((m) => m.email).join(', ')}
                    {teamProjects.length > 0 && ` · ${tn(teamProjects.length, '1 project', '{count} projects')}`}
                  </span>
                </span>
                {admin && (
                  <>
                    <MenuButton label={t('Members of {name}', { name: team.name })} items={items} placement="bottom-end" width={280} className="flex h-[30px] items-center rounded-lg px-2.5 text-[13px] text-text2 hover:bg-hover hover:text-ink">
                      {t('Members')}
                    </MenuButton>
                    <IconButton
                      label={t('Delete team {name}', { name: team.name })}
                      onClick={async () => {
                        const ok = await confirmDialog(t('The members stay in the organization.'), {
                          title: t('Delete team “{name}”?', { name: team.name }),
                          confirmLabel: t('Delete'),
                          danger: true
                        })
                        if (ok && (await call('org.deleteTeam', o.id, team.id))) onChanged()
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
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('Team name')} aria-label={t('Team name')} />
          <Button type="submit" disabled={!name.trim()}>
            <Plus size={14} /> {t('Create team')}
          </Button>
        </form>
      )}
    </div>
  )
}

const POLICY_LABELS: { key: Exclude<keyof OrgPolicies, 'allowedHarnesses' | 'artifactConnectors'>; label: string; hint: string }[] = [
  { key: 'requireSafetyCode', label: 'Safety code required', hint: 'New members only get keys once their code has been compared.' },
  { key: 'allowLinks', label: 'Allow read links', hint: 'Snapshots anyone with the address can read.' },
  { key: 'allowExternalSharing', label: 'Allow sharing outside', hint: 'Share projects with people outside the organization too.' }
]

function Policies({ o, admin, onChanged }: { o: OrgDetail; admin: boolean; onChanged: () => void }) {
  const call = useShareAct()
  const [busy, setBusy] = useState(false)
  return (
    <div className="flex flex-col">
      {POLICY_LABELS.map((p) => (
        <div key={p.key} className="flex items-start gap-3 border-b border-line-soft py-2 last:border-0">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-[14px]">{t(p.label)}</span>
            <span className="text-[12.5px] leading-snug text-muted">{t(p.hint)}</span>
          </span>
          <Switch
            checked={o.policies[p.key]}
            label={t(p.label)}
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
  ['off', 'Off – live pages use no connectors'],
  ['read', 'Read only'],
  ['on', 'Read and change (each change is confirmed first)'],
  ['auto', 'Read and change without asking (agree once per page)']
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
        <span className="text-[14px]">{t('Connectors in live pages')}</span>
        <span className="text-[12.5px] leading-snug text-muted">{t(ARTIFACT_POLICY_HINT)}</span>
      </span>
      <RadioGroup label={t('Connectors in live pages')} className="flex flex-col gap-1.5">
        {ARTIFACT_MODES.map(([id, label]) => (
          <label key={id} className={cx('flex items-center gap-2 text-[13.5px]', disabled ? 'text-muted' : 'cursor-pointer')}>
            <Radio checked={p.mode === id} onSelect={() => !disabled && void save({ ...p, mode: id })} label={t(label)} />
            {t(label)}
          </label>
        ))}
      </RadioGroup>
      {p.mode === 'auto' && (
        <span className="text-[12.5px] leading-snug text-muted">
          {t('Changing without asking only applies if a member also allows it in their settings under Live pages and explicitly ticks it when agreeing to a page. Every call is in the page’s log.')}
        </span>
      )}
      {p.mode !== 'off' && (
        <>
          <div className="flex items-start gap-3 pt-1">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[14px]">{t('All connectors allowed')}</span>
              <span className="text-[12.5px] leading-snug text-muted">{t('Off: only connectors with these addresses. Local connectors (programs on the device) are then not allowed.')}</span>
            </span>
            <Switch checked={p.hosts === null} label={t('All connectors allowed')} disabled={disabled || (p.hosts === null && !draft.trim())} onChange={(on) => void (on ? save({ ...p, hosts: null }) : save({ ...p, hosts: [draft.trim().toLowerCase()] }).then((ok) => ok && setDraft('')))} />
          </div>
          {p.hosts !== null && (
            <div className="flex flex-col gap-1">
              {hosts.map((h) => (
                <div key={h} className="flex items-center gap-2 text-[13.5px]">
                  <span className="min-w-0 flex-1 truncate">{h}</span>
                  {hosts.length > 1 && (
                    <IconButton label={t('Remove {name}', { name: h })} disabled={disabled} onClick={() => void save({ ...p, hosts: hosts.filter((x) => x !== h) })}>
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
              <input className={cx(inputCls, 'flex-1')} placeholder={t('mcp.example.com or *.example.com')} value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)} aria-label={t('Connector address')} />
              <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
                {p.hosts === null ? t('Allow only these') : t('Add')}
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
          <span className="text-[14px]">{t('All harnesses allowed')}</span>
          <span className="text-[12.5px] leading-snug text-muted">{t(HARNESS_POLICY_HINT)}</span>
        </span>
        <Switch checked={list === null} label={t('All harnesses allowed')} disabled={disabled} onChange={(on) => void save(on ? null : [...HARNESS_IDS])} />
      </div>
      {list !== null && (
        <div className="flex flex-col gap-1.5 pl-0.5" role="group" aria-label={t('Allowed harnesses')}>
          {HARNESS_IDS.map((h) => {
            const on = list.includes(h)
            const last = on && list.length === 1
            return (
              <label key={h} className={cx('flex items-center gap-2 text-[13.5px]', disabled || last ? 'text-muted' : 'cursor-pointer')} title={last ? t('At least one harness must stay allowed') : undefined}>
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
    if (await call('org.saveRecoveryPdf', o.id, part)) toast.success(t('Kit saved – best print it and delete the file afterwards'))
  }
  const start = async () => {
    if (o.hasRecovery) {
      const ok = await confirmDialog(t('The previous 24 words and all parts of them will no longer be valid. Destroy the old copies as soon as the new ones are kept safe.'), {
        title: t('Set up emergency access again?'),
        confirmLabel: t('Set up again')
      })
      if (!ok) return
    }
    const r = await call('org.createRecovery', o.id)
    if (r) setView({ kind: 'words', words: r.words })
  }

  if (view.kind === 'idle')
    return (
      <div className="flex flex-col items-start gap-2">
        <span className={cx('text-[13.5px]', o.hasRecovery ? (o.recoveryProblem ? 'text-text2' : 'text-ok') : 'text-text2')}>{o.hasRecovery ? t('Set up.') : t('Not set up yet.')}</span>
        {o.recoveryProblem && <p className="rounded-lg bg-danger-bg px-3 py-2 text-[12.5px] leading-relaxed text-danger">{o.recoveryProblem}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={o.hasRecovery ? 'secondary' : 'primary'} onClick={() => void start()}>
            <KeyRound size={13} /> {o.hasRecovery ? t('Set up again') : t('Set up emergency access')}
          </Button>
          {o.hasRecovery && (
            <Button size="sm" variant="ghost" onClick={() => setView({ kind: 'restore' })}>
              <Puzzle size={13} /> {t('Restore access')}
            </Button>
          )}
        </div>
      </div>
    )

  if (view.kind === 'check')
    return (
      <WordCheck
        prompt={view.part === null ? undefined : t('To check, from part {n}: which words are at these positions?', { n: view.part + 1 })}
        onBack={() => setView(view.back)}
        onConfirm={async (check) => {
          const r = await call('org.confirmRecovery', o.id, check, view.part)
          if (r) {
            toast.success(t('Emergency access set up'))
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
        <span className="text-[13.5px] font-medium text-ok">{t('Access restored.')}</span>
        <ul className="list-disc pl-5 text-[13px] leading-relaxed text-text2">
          <li>
            {view.regained.spaces > 1
              ? tn(view.regained.spaces - 1, 'Your account has the organization’s keys again (including 1 team).', 'Your account has the organization’s keys again (including {count} teams).')
              : t('Your account has the organization’s keys again.')}
            {view.regained.projects > 0 ? ' ' + tn(view.regained.projects, 'One project is readable again and is being synced.', '{count} projects are readable again and are being synced.') : ''}
          </li>
          <li>{t('Waiting members now get their keys from this device (if their safety code is confirmed).')}</li>
          <li>{t('You can remove members, create teams and rotate keys again.')}</li>
        </ul>
        <span className="text-[13px] text-text2">{t('For checking, the 24 emergency words (assembled from the parts if you used parts):')}</span>
        <WordGrid words={view.words} />
        <p className="rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          {t('The words are not stored anywhere. Whoever has them gets into all projects of the organization. If words or parts were in the wrong hands, the owner should set up emergency access again.')}
        </p>
        <Button className="self-start" onClick={() => setView({ kind: 'idle' })}>
          {t('Done', undefined, 'finish')}
        </Button>
      </div>
    )

  if (view.kind === 'parts')
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] leading-relaxed text-text2">
          {(() => {
            const [before, bold, after] = t('Emergency access is now split into {count} parts. Give each part to a different person, e.g. three admins. **Any two parts are enough** to restore, a single one reveals nothing. The code number belongs to the words.', {
              count: PART_COUNT
            }).split('**')
            return (
              <>
                {before}
                <strong>{bold}</strong>
                {after}
              </>
            )
          })()}
        </p>
        {view.parts.map((p, i) => (
          <div key={p.tag} className="flex flex-col gap-2 rounded-xl border border-line2 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13.5px] font-medium">
                {t('Part {n} of {count} · Code number', { n: i + 1, count: PART_COUNT })} <span className="font-mono">{p.tag}</span>
              </span>
              <Button size="sm" onClick={() => void savePdf(i)}>
                <FileDown size={13} /> {t('Save as PDF')}
              </Button>
            </div>
            <WordGrid words={p.words} />
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => setView({ kind: 'check', back: view, part: Math.floor(Math.random() * PART_COUNT) })}>
            {t('All parts are handed out')}
          </Button>
          <Button variant="ghost" onClick={() => setView({ kind: 'words', words: view.words })}>
            {t('Keep as 24 words after all')}
          </Button>
        </div>
      </div>
    )

  return (
    <div className="flex flex-col gap-3">
      <WordGrid words={view.words} />
      <p className="rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
        {t('The words are shown exactly once and stored nowhere. Whoever has them gets into all projects of the organization – keep them like a master key. So that no one holds the master key alone, they can also be split into {count} parts, of which 2 are enough.', { count: PART_COUNT })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => setView({ kind: 'check', back: view, part: null })}>
          {t('I have written them down')}
        </Button>
        <Button onClick={() => void savePdf(null)}>
          <FileDown size={13} /> {t('Save as PDF')}
        </Button>
        <Button
          onClick={async () => {
            const r = await call('org.splitRecovery', o.id)
            if (r) setView({ kind: 'parts', words: view.words, parts: r.parts })
          }}
        >
          <Puzzle size={13} /> {t('Split into {count} parts (2 are enough)', { count: PART_COUNT })}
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
        {t('Afterwards your account has the organization’s keys again, even if no other admin device is left. What do you have?')}
      </span>
      <RadioGroup label={t('Type of emergency access')} className="flex flex-col gap-1.5">
        {(
          [
            ['parts', t('Two of the {count} parts (each with code number and 24 words)', { count: PART_COUNT })],
            ['words', t('The 24 emergency words in one piece (not split)')]
          ] as const
        ).map(([id, label]) => (
          <label key={id} className="flex cursor-pointer items-center gap-2 text-[13.5px]">
            <Radio checked={mode === id} onSelect={() => setMode(id)} label={label} />
            {label}
          </label>
        ))}
      </RadioGroup>
      {mode === 'words' ? (
        <WordsInput value={whole} onChange={setWhole} label={t('The 24 emergency words')} />
      ) : (
        parts.map((p, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-xl border border-line2 p-3">
            <label className="flex items-center gap-2 text-[13px]">
              <span className="whitespace-nowrap font-medium">{t('Part {n} · Code number', { n: i + 1 })}</span>
              <input className={cx(inputCls, 'w-[90px] font-mono')} inputMode="numeric" value={p.tag} onChange={(e) => set(i, { tag: e.target.value })} aria-label={t('Code number of part {n}', { n: i + 1 })} autoComplete="off" />
            </label>
            <WordsInput value={p.words} onChange={(words) => set(i, { words })} label={t('Words of part {n}', { n: i + 1 })} />
          </div>
        ))
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || !ready}>
          {busy ? <Spinner /> : mode === 'words' ? <KeyRound size={14} /> : <Puzzle size={14} />} {t('Restore')}
        </Button>
        <Button type="button" variant="ghost" onClick={onBack}>
          {t('Back')}
        </Button>
      </div>
    </form>
  )
}
