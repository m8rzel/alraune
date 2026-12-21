// Abschnitt „Wer Zugriff hat“ oben im Teilen-Dialog: nur eingeladene Personen, alle in einer Organisation oder ein Team.
// „Alle in …“ legt das Projekt in den Bereich der Organisation (bzw. des Teams): dann sehen es alle Mitglieder, auch wer später
// dazukommt, ohne dass man jede Person einzeln einlädt. Vor dem Wechsel steht, wer danach Zugriff hat und wer ihn verliert.
import { useEffect, useState } from 'react'
import { Building2 } from 'lucide-react'
import type { OrgDetail, ProjectShare } from '@shared/api/share'
import { friendlyError, invoke, onUiEvent, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { Select } from '../controls'
import { Button, Spinner } from '../ui'
import { onShareEvent } from './shareApi'
import {
  LEAVE_ORG_BLOCKED, accessOptions, accessTarget, accessValue, adminOrgs, leavingOrgBlocked, moveAvailability, moveConsequences, moveErrorText,
  notOrgAdminText, projectTeam, type AccessOrg, type MoveTarget
} from './shareModel'

function SectionTitle({ children }: { children: string }) {
  return <h3 className="m-0 text-[13px] font-medium text-muted">{children}</h3>
}

/** Details (mit Teams) der Organisationen, in die man teilen darf; lädt neu bei Änderungen am Teilen */
function useOrgDetails(ids: string[]): Record<string, OrgDetail> {
  const [details, setDetails] = useState<Record<string, OrgDetail>>({})
  const key = ids.join('|')
  useEffect(() => {
    let alive = true
    const load = () =>
      void Promise.all(ids.map((id) => invoke('org.get', id).then((d) => [id, d] as const, () => null))).then((r) => {
        if (alive) setDetails(Object.fromEntries(r.filter((x): x is readonly [string, OrgDetail] => x !== null)))
      })
    load()
    const off = onUiEvent((e) => {
      if (onShareEvent(e)) load()
    })
    return () => {
      alive = false
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return details
}

export function Access({ share, onMoved }: { share: ProjectShare; onMoved: () => void }) {
  const s = useStore()
  const orgs = useApi('org.list', [], onShareEvent)
  const list = orgs.data ?? []
  const fromOrg = share.scope === 'org' ? share.orgId : null
  // Ziele: Organisationen, in denen ich verwalte, und die, in der das Projekt gerade liegt
  const targets = list.filter((o) => !o.locked && (adminOrgs([o]).length > 0 || o.id === fromOrg))
  const details = useOrgDetails(targets.map((o) => o.id))
  const [choice, setChoice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!orgs.data) return null
  const availability = moveAvailability(share.myRole, share.scope, orgs.data)
  if (availability === 'notManager') return null

  if (availability !== 'ok')
    return (
      <div className="flex flex-col gap-2">
        <SectionTitle>Wer Zugriff hat</SectionTitle>
        <span className="text-[12.5px] leading-relaxed text-muted">
          {availability === 'noOrgs'
            ? 'Mit einer Organisation teilst du ein Projekt mit allen Mitgliedern oder einem Team auf einmal, statt jede Person einzeln einzuladen. Organisationen legst du in den Einstellungen an.'
            : notOrgAdminText(orgs.data)}
        </span>
        {availability === 'noOrgs' && (
          <Button size="sm" variant="ghost" className="self-start" onClick={() => s.openSettings('org')}>
            <Building2 size={13} /> Zu den Organisationen
          </Button>
        )}
      </div>
    )

  const current = fromOrg ? details[fromOrg] : undefined
  const currentTarget: MoveTarget = fromOrg ? { orgId: fromOrg, teamId: projectTeam(current, share.projectId)?.id ?? null } : { orgId: null, teamId: null }
  const currentValue = accessValue(currentTarget)
  const blocked = (orgId: string | null) => (leavingOrgBlocked(fromOrg, orgId, current?.policies.allowExternalSharing) ? LEAVE_ORG_BLOCKED : undefined)
  const accessOrgs: AccessOrg[] = targets.map((o) => {
    const d = details[o.id]
    return { id: o.id, name: d?.name ?? o.name, memberCount: d?.members.length ?? o.memberCount, teams: d ? d.teams.map((t) => ({ id: t.id, name: t.name, memberCount: t.members.length })) : null }
  })
  const options = accessOptions(accessOrgs, blocked)
  // Solange das Team des Projekts noch nicht feststeht, nichts anbieten, was falsch „schon dort“ wäre
  const loadingCurrent = fromOrg !== null && !current
  const value = choice ?? currentValue

  const chosen = choice ? accessTarget(choice) : null
  const destOrg = chosen?.orgId ? details[chosen.orgId] : undefined
  const teamName = chosen?.teamId ? (destOrg?.teams.find((t) => t.id === chosen.teamId)?.name ?? null) : null
  const destName = !chosen ? '' : chosen.orgId === null ? 'Nur eingeladene Personen' : teamName ? `Team „${teamName}“` : `alle in „${destOrg?.name ?? 'Organisation'}“`
  const others = share.members.filter((m) => !m.self).map((m) => m.email)
  const targetMembers = !chosen?.orgId || !destOrg ? [] : chosen.teamId ? (destOrg.teams.find((t) => t.id === chosen.teamId)?.members.map((m) => m.email) ?? []) : destOrg.members.map((m) => m.email)
  const result = chosen ? moveConsequences(chosen, { orgName: destOrg?.name, teamName }, others, targetMembers) : null

  const reset = () => {
    setChoice(null)
    setError(null)
  }
  const apply = async () => {
    if (!chosen) return
    setBusy(true)
    setError(null)
    try {
      await invoke('org.moveProject', share.projectId, chosen.orgId, chosen.teamId)
      toast.success(chosen.orgId === null ? 'Projekt ist wieder privat' : `Geteilt mit ${destName}`)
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
      <SectionTitle>Wer Zugriff hat</SectionTitle>
      <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
        <Select
          label="Wer Zugriff hat"
          value={value}
          onChange={(v) => {
            setError(null)
            setChoice(v === currentValue ? null : v)
          }}
          options={options}
          disabled={busy || loadingCurrent}
          width={320}
          className="@[480px]:max-w-[320px]"
        />
        {loadingCurrent && <Spinner />}
      </div>
      {!chosen && (
        <span className="text-[12.5px] leading-relaxed text-muted">
          {fromOrg
            ? 'Alle Mitglieder sehen das Projekt mit allen Threads, Docs und Designs, auch wer später dazukommt.'
            : 'Mit „Alle in …“ teilst du das ganze Projekt mit der Organisation oder einem Team auf einmal, auch mit allen, die später dazukommen.'}
        </span>
      )}
      {chosen && result && (
        <div className="flex flex-col gap-2.5 rounded-xl border border-line2 p-3.5" role="group" aria-label="Zugriff ändern bestätigen">
          <span className="text-[14px] font-medium">{chosen.orgId === null ? 'Nur noch eingeladene Personen?' : `Mit ${destName} teilen?`}</span>
          <span className="text-[13px] leading-relaxed text-text2">{chosen.orgId === null ? `${result.access} Personen lädst du danach wieder einzeln ein.` : result.access}</span>
          {result.losing.length > 0 && (
            <span className="rounded-lg bg-warn-bg px-3 py-2 text-[12.5px] leading-relaxed text-text2">
              {result.losing.length === 1 ? 'Diese Person verliert' : 'Diese Personen verlieren'} den Zugriff: <span className="text-ink">{result.losing.join(', ')}</span>.{' '}
              {result.losing.length === 1 ? 'Was sie schon gesehen hat, bleibt bei ihr.' : 'Was sie schon gesehen haben, bleibt bei ihnen.'}
            </span>
          )}
          {share.scope === 'shared' && others.length > 0 && chosen.orgId !== null && (
            <span className="text-[12.5px] leading-relaxed text-muted">Einzelne Freigaben an diesem Projekt enden; Zugriff regelt danach die Organisation.</span>
          )}
          {error && <span className="text-[12.5px] leading-relaxed text-danger">{error}</span>}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy || (chosen.orgId !== null && !destOrg)} onClick={apply}>
              {busy ? <Spinner /> : null} {chosen.orgId === null ? 'Privat machen' : 'Teilen'}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={reset}>
              Abbrechen
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
