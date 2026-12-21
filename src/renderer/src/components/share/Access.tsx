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
  LEAVE_ORG_BLOCKED, accessOptions, accessTarget, accessValue, isOrgAdmin, leavingOrgBlocked, moveAvailability, moveConsequences, moveErrorText,
  notOrgAdminText, projectTeam, type AccessOrg, type MoveTarget
} from './shareModel'
import { t } from '@shared/i18n'

function SectionTitle({ children }: { children: string }) {
  return <h3 className="m-0 text-[13px] font-medium text-muted">{children}</h3>
}

/** Details (mit Teams) der Organisationen, in die man teilen darf, und die Kennungen, deren Laden fehlschlug; lädt neu bei Änderungen am Teilen */
function useOrgDetails(ids: string[]): { details: Record<string, OrgDetail>; failed: string[] } {
  const [state, setState] = useState<{ details: Record<string, OrgDetail>; failed: string[] }>({ details: {}, failed: [] })
  const key = ids.join('|')
  useEffect(() => {
    let alive = true
    const load = () =>
      void Promise.all(ids.map((id) => invoke('org.get', id).then((d) => ({ id, d }), () => ({ id, d: null })))).then((r) => {
        if (!alive) return
        const details: Record<string, OrgDetail> = {}
        for (const x of r) if (x.d) details[x.id] = x.d
        setState({ details, failed: r.filter((x) => !x.d).map((x) => x.id) })
      })
    load()
    const off = onUiEvent((e) => {
      if (onShareEvent(e)) load()
    })
    return () => {
      alive = false
      off()
    }
  }, [key])
  return state
}

export function Access({ share, onMoved }: { share: ProjectShare; onMoved: () => void }) {
  const s = useStore()
  const orgs = useApi('org.list', [], onShareEvent)
  const list = orgs.data ?? []
  const fromOrg = share.scope === 'org' ? share.orgId : null
  // Ziele: Organisationen, in denen ich verwalte, und die, in der das Projekt gerade liegt
  const targets = list.filter((o) => !o.locked && (isOrgAdmin(o.role) || o.id === fromOrg))
  const { details, failed } = useOrgDetails(targets.map((o) => o.id))
  const [choice, setChoice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!orgs.data) return null
  const availability = moveAvailability(share.myRole, share.scope, orgs.data)
  if (availability === 'notManager') return null

  if (availability !== 'ok')
    return (
      <div className="flex flex-col gap-2">
        <SectionTitle>{t('Who has access')}</SectionTitle>
        <span className="text-[12.5px] leading-relaxed text-muted">
          {availability === 'noOrgs'
            ? t('With an organization you share with all members or a team at once instead of inviting each person. You create organizations in Settings.')
            : notOrgAdminText(orgs.data)}
        </span>
        {availability === 'noOrgs' && (
          <Button size="sm" variant="ghost" className="self-start" onClick={() => s.openSettings('org')}>
            <Building2 size={13} /> {t('Go to organizations')}
          </Button>
        )}
      </div>
    )

  const current = fromOrg ? details[fromOrg] : undefined
  const currentTarget: MoveTarget = fromOrg ? { orgId: fromOrg, teamId: projectTeam(current, share.projectId)?.id ?? null } : { orgId: null, teamId: null }
  const currentValue = accessValue(currentTarget)
  // Richtlinie unbekannt, weil die Organisation nicht lädt: Herausnehmen vorsichtshalber gesperrt (Server-Standard ist „aus“)
  const allowExternal = current ? current.policies.allowExternalSharing : fromOrg && failed.includes(fromOrg) ? false : undefined
  const blocked = (orgId: string | null) => (leavingOrgBlocked(fromOrg, orgId, allowExternal) ? t(LEAVE_ORG_BLOCKED) : undefined)
  const accessOrgs: AccessOrg[] = targets.map((o) => {
    const d = details[o.id]
    return {
      id: o.id,
      name: d?.name ?? o.name,
      memberCount: d?.members.length ?? o.memberCount,
      teams: d ? d.teams.map((team) => ({ id: team.id, name: team.name, memberCount: team.members.length })) : null,
      manage: isOrgAdmin(o.role)
    }
  })
  const options = accessOptions(accessOrgs, blocked, currentValue)
  // Solange das Team des Projekts noch nicht feststeht, nichts anbieten, was falsch „schon dort“ wäre – außer das Laden schlug fehl
  const currentFailed = fromOrg !== null && failed.includes(fromOrg)
  const loadingCurrent = fromOrg !== null && !current && !currentFailed
  const value = choice ?? currentValue

  const chosen = choice ? accessTarget(choice) : null
  const destOrg = chosen?.orgId ? details[chosen.orgId] : undefined
  const teamName = chosen?.teamId ? (destOrg?.teams.find((team) => team.id === chosen.teamId)?.name ?? null) : null
  const destName = !chosen ? '' : chosen.orgId === null ? t('Only invited people') : teamName ? t('Team “{team}”', { team: teamName }) : t('everyone in “{org}”', { org: destOrg?.name ?? t('Organization') })
  const others = share.members.filter((m) => !m.self).map((m) => m.email)
  const targetMembers = !chosen?.orgId || !destOrg ? [] : chosen.teamId ? (destOrg.teams.find((team) => team.id === chosen.teamId)?.members.map((m) => m.email) ?? []) : destOrg.members.map((m) => m.email)
  const destFailed = !!chosen?.orgId && failed.includes(chosen.orgId)
  const orgName = (id: string) => list.find((o) => o.id === id)?.name ?? t('Organization')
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
      toast.success(chosen.orgId === null ? t('Project is private again') : t('Shared with {where}', { where: destName }))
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
      <SectionTitle>{t('Who has access')}</SectionTitle>
      <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
        <Select
          label={t('Who has access')}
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
      {currentFailed && fromOrg && (
        <span className="text-[12.5px] leading-relaxed text-danger">
          {t('“{org}” could not be loaded – so teams, who has access right now and their policies cannot be shown. Open the dialog again later.', { org: orgName(fromOrg) })}
        </span>
      )}
      {!chosen && (
        <span className="text-[12.5px] leading-relaxed text-muted">
          {fromOrg
            ? t('All members see the project with all threads, docs and designs, including anyone who joins later.')
            : t('With “Everyone in …” you share the whole project with the organization or a team at once, including everyone who joins later.')}
        </span>
      )}
      {chosen && result && (
        <div className="flex flex-col gap-2.5 rounded-xl border border-line2 p-3.5" role="group" aria-label={t('Confirm access change')}>
          <span className="text-[14px] font-medium">{chosen.orgId === null ? t('Only invited people from now on?') : t('Share with {where}?', { where: destName })}</span>
          <span className="text-[13px] leading-relaxed text-text2">{chosen.orgId === null ? t('{access} You then invite people individually again.', { access: result.access }) : result.access}</span>
          {result.losing.length > 0 && (
            <span className="rounded-lg bg-warn-bg px-3 py-2 text-[12.5px] leading-relaxed text-text2">
              {(() => {
                const [before, after] = (
                  result.losing.length === 1
                    ? t('This person loses access: {people}. What they have already seen stays with them.')
                    : t('These people lose access: {people}. What they have already seen stays with them.')
                ).split('{people}')
                return (
                  <>
                    {before}
                    <span className="text-ink">{result.losing.join(', ')}</span>
                    {after}
                  </>
                )
              })()}
            </span>
          )}
          {share.scope === 'shared' && others.length > 0 && chosen.orgId !== null && (
            <span className="text-[12.5px] leading-relaxed text-muted">{t('Individual shares of this project end; the organization controls access afterwards.')}</span>
          )}
          {destFailed && chosen.orgId && (
            <span className="text-[12.5px] leading-relaxed text-danger">{t('“{org}” could not be loaded – open the dialog again later.', { org: orgName(chosen.orgId) })}</span>
          )}
          {error && <span className="text-[12.5px] leading-relaxed text-danger">{error}</span>}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy || (chosen.orgId !== null && !destOrg)} onClick={apply}>
              {busy ? <Spinner /> : null} {chosen.orgId === null ? t('Make private') : t('Share')}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={reset}>
              {t('Cancel')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
