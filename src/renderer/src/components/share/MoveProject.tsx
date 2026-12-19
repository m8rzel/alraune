// Abschnitt „Organisation“ im Teilen-Dialog: Projekt in eine Organisation (optional ein Team) verschieben
// oder zurück in den privaten Bereich. Vor dem Verschieben steht, wer danach Zugriff hat und wer ihn verliert.
import { useState } from 'react'
import { ArrowRightLeft, Building2 } from 'lucide-react'
import type { ProjectShare } from '@shared/api/share'
import { friendlyError, invoke, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { Select } from '../controls'
import { Button, Spinner } from '../ui'
import { onShareEvent } from './shareApi'
import { LEAVE_ORG_BLOCKED, PRIVATE_TARGET, adminOrgs, leavingOrgBlocked, locationText, moveAvailability, moveConsequences, moveErrorText, notOrgAdminText, projectTeam, sameTarget, type MoveTarget } from './shareModel'

const WHOLE_ORG = ''

function SectionTitle({ children }: { children: string }) {
  return <h3 className="m-0 text-[13px] font-medium text-muted">{children}</h3>
}

export function MoveProject({ share, onMoved }: { share: ProjectShare; onMoved: () => void }) {
  const s = useStore()
  const orgs = useApi('org.list', [], onShareEvent)
  const current = useApi('org.get', share.orgId ? [share.orgId] : null, onShareEvent)
  const [dest, setDest] = useState('')
  const [team, setTeam] = useState(WHOLE_ORG)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const destOrgId = dest && dest !== PRIVATE_TARGET ? dest : null
  const target = useApi('org.get', destOrgId ? [destOrgId] : null)

  if (orgs.error && !orgs.data) return null
  if (!orgs.data) return null
  const availability = moveAvailability(share.myRole, share.scope, orgs.data)
  if (availability === 'notManager') return null

  if (availability !== 'ok')
    return (
      <div className="flex flex-col gap-2">
        <SectionTitle>Organisation</SectionTitle>
        <span className="text-[12.5px] leading-relaxed text-muted">
          {availability === 'noOrgs'
            ? 'In einer Organisation sehen alle Mitglieder ein Projekt, ohne dass du es mit jeder Person einzeln teilst. Organisationen legst du in den Einstellungen an.'
            : notOrgAdminText(orgs.data)}
        </span>
        {availability === 'noOrgs' && (
          <Button size="sm" variant="ghost" className="self-start" onClick={() => s.openSettings('org')}>
            <Building2 size={13} /> Zu den Organisationen
          </Button>
        )}
      </div>
    )

  const currentTeam = projectTeam(current.data, share.projectId)
  const currentTeamId = currentTeam?.id ?? null
  const currentTeamName = currentTeam?.name ?? null
  const here = locationText(share.scope, current.data?.name, currentTeamName)
  const currentTarget: MoveTarget | null =
    share.scope === 'org' ? { orgId: share.orgId, teamId: currentTeamId } : share.scope === 'private' ? { orgId: null, teamId: null } : null

  const fromOrg = share.scope === 'org' ? share.orgId : null
  const blocked = (orgId: string | null) => (leavingOrgBlocked(fromOrg, orgId, current.data?.policies.allowExternalSharing) ? LEAVE_ORG_BLOCKED : undefined)
  const destOptions = [
    ...(share.scope === 'org' || share.scope === 'shared'
      ? [{ value: PRIVATE_TARGET, label: 'Privat – nur deine Geräte', description: blocked(null) ?? 'Niemand sonst hat Zugriff.', disabled: blocked(null) }]
      : []),
    ...adminOrgs(orgs.data).map((o) => {
      // Die Organisation, in der das Projekt schon liegt: als solche kennzeichnen; wählbar bleibt sie nur für einen Team-Wechsel
      const isHere = fromOrg === o.id
      const noTeams = isHere && current.data?.teams.length === 0
      const count = `${o.memberCount} ${o.memberCount === 1 ? 'Mitglied' : 'Mitglieder'}`
      return { value: o.id, label: o.name, description: blocked(o.id) ?? (isHere ? `Liegt gerade hier · ${count}` : count), disabled: blocked(o.id) ?? noTeams }
    })
  ]
  const t = target.data
  const teamOptions = [{ value: WHOLE_ORG, label: 'Ganze Organisation', description: 'Alle Mitglieder' }, ...(t?.teams ?? []).map((x) => ({ value: x.id, label: `Team „${x.name}“`, description: x.members.length === 0 ? 'Noch niemand im Team' : `${x.members.length} ${x.members.length === 1 ? 'Person' : 'Personen'}` }))]
  const chosen: MoveTarget | null = dest === PRIVATE_TARGET ? { orgId: null, teamId: null } : destOrgId ? { orgId: destOrgId, teamId: team || null } : null
  const teamName = t?.teams.find((x) => x.id === team)?.name ?? null
  const destName = dest === PRIVATE_TARGET ? 'Privat' : teamName ? `Team „${teamName}“` : t ? `Organisation „${t.name}“` : ''
  const already = chosen !== null && currentTarget !== null && sameTarget(chosen, currentTarget)
  const waiting = (destOrgId !== null && !t) || (share.scope === 'org' && share.orgId !== null && !current.data && !current.error)
  const others = share.members.filter((m) => !m.self).map((m) => m.email)
  const targetMembers = !t ? [] : team ? (t.teams.find((x) => x.id === team)?.members.map((m) => m.email) ?? []) : t.members.map((m) => m.email)
  const result = chosen ? moveConsequences(chosen, { orgName: t?.name, teamName }, others, targetMembers) : null

  const reset = () => {
    setDest('')
    setTeam(WHOLE_ORG)
    setConfirming(false)
    setError(null)
  }

  const move = async () => {
    if (!chosen) return
    setBusy(true)
    setError(null)
    try {
      await invoke('org.moveProject', share.projectId, chosen.orgId, chosen.teamId)
      toast.success(chosen.orgId === null ? 'Projekt ist wieder privat' : `Projekt liegt jetzt in ${destName}`)
      reset()
      onMoved()
    } catch (err) {
      setError(moveErrorText(friendlyError(err)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <SectionTitle>Organisation</SectionTitle>
      <span className="text-[12.5px] leading-relaxed text-muted">
        Liegt gerade: <span className="text-text2">{here}</span>. In einer Organisation sehen alle Mitglieder das Projekt, ohne dass du es mit jeder Person einzeln teilst.
      </span>
      {!confirming ? (
        <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
          <Select
            label="Verschieben nach"
            placeholder={share.scope === 'org' ? 'Woandershin verschieben …' : 'Verschieben nach …'}
            value={dest}
            onChange={(v) => {
              setDest(v)
              setTeam(WHOLE_ORG)
              setError(null)
            }}
            options={destOptions}
            width={280}
            className="@[480px]:max-w-[220px]"
          />
          {destOrgId && t && t.teams.length > 0 && (
            <Select label="Team" value={team} onChange={setTeam} options={teamOptions} width={260} className="@[480px]:max-w-[200px]" />
          )}
          <Button className="self-start @[480px]:self-auto" disabled={!chosen || already || waiting} onClick={() => setConfirming(true)}>
            {waiting ? <Spinner /> : <ArrowRightLeft size={14} />} Verschieben …
          </Button>
        </div>
      ) : (
        result && (
          <div className="flex flex-col gap-2.5 rounded-xl border border-line2 p-3.5" role="group" aria-label="Verschieben bestätigen">
            <span className="text-[14px] font-medium">{chosen?.orgId === null ? 'Zurück in privat verschieben?' : `Nach ${destName} verschieben?`}</span>
            <span className="text-[13px] leading-relaxed text-text2">{result.access}</span>
            {result.losing.length > 0 && (
              <span className="rounded-lg bg-warn-bg px-3 py-2 text-[12.5px] leading-relaxed text-text2">
                {result.losing.length === 1 ? 'Diese Person verliert' : 'Diese Personen verlieren'} den Zugriff: <span className="text-ink">{result.losing.join(', ')}</span>.{' '}
                {result.losing.length === 1 ? 'Was sie schon gesehen hat, bleibt bei ihr.' : 'Was sie schon gesehen haben, bleibt bei ihnen.'}
              </span>
            )}
            {share.scope === 'shared' && others.length > 0 && chosen?.orgId !== null && (
              <span className="text-[12.5px] leading-relaxed text-muted">Einzelne Freigaben an diesem Projekt enden; Zugriff regelt danach die Organisation.</span>
            )}
            {error && <span className="text-[12.5px] leading-relaxed text-danger">{error}</span>}
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" disabled={busy} onClick={move}>
                {busy ? <Spinner /> : null} Verschieben
              </Button>
              <Button variant="ghost" disabled={busy} onClick={reset}>
                Abbrechen
              </Button>
            </div>
          </div>
        )
      )}
      {already && !confirming && <span className="text-[12.5px] text-muted">Das Projekt liegt schon dort.</span>}
    </div>
  )
}
