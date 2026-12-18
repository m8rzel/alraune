// IPC für Teilen, Links, Abo und Organisationen (share.*, billing.*, org.*). Alles läuft über die Sync-Engine:
// bei „Nur lokal“ gibt es keinen Netzverkehr (share.get liefert dann scope 'local', Listen sind leer).
import { shell } from 'electron'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { handle } from '../ipc/handle'
import { BillingService } from './billing'
import type { SyncEngine } from './engine'
import { LinkService } from './links'
import { OrgService } from './orgs'
import { ShareService } from './share'

export function registerShareIpc(e: SyncEngine): void {
  const repo = getRepo()
  const emit = (): void => emitUi({ type: 'share.updated' })
  const share = new ShareService(e, { repo, emit })
  const links = new LinkService(e, repo, emit)
  share.links = links
  const orgs = new OrgService(e, share, repo, emit)
  const billing = new BillingService(e, (url) => shell.openExternal(url))
  // Live-Meldung zum Abo: Oberfläche holt neu (Bereiche und Organisationen stößt ShareService an)
  e.onLive((m) => {
    if (m.type === 'billing') emit()
  })

  handle('share.get', async (projectId) => share.get(projectId))
  handle('share.lookup', async (email) => share.lookup(email))
  handle('share.add', async (projectId, email, role, confirmedCode) => share.add(projectId, email, role, confirmedCode))
  handle('share.setRole', async (projectId, account, role) => share.setRole(projectId, account, role))
  handle('share.remove', async (projectId, account) => share.remove(projectId, account))
  handle('share.verify', async (account, shownCode) => share.verify(account, shownCode))
  handle('share.leave', async (projectId) => share.leave(projectId))
  handle('share.withMe', async () => share.withMe())
  handle('share.linkCreate', async (projectId, days) => links.create(projectId, days))
  handle('share.linkRefresh', async (linkId) => links.refresh(linkId))
  handle('share.linkDelete', async (linkId) => links.remove(linkId))

  handle('billing.get', async () => billing.get())
  handle('billing.checkout', async (tier, interval) => billing.checkout(tier, interval))
  handle('billing.portal', async () => billing.portal())

  handle('org.list', async () => orgs.list())
  handle('org.get', async (orgId) => orgs.get(orgId))
  handle('org.create', async (name) => orgs.create(name))
  handle('org.rename', async (orgId, name) => orgs.rename(orgId, name))
  handle('org.setPolicies', async (orgId, p) => orgs.setPolicies(orgId, p))
  handle('org.invite', async (orgId, email, role) => orgs.invite(orgId, email, role))
  handle('org.cancelInvite', async (orgId, inviteId) => orgs.cancelInvite(orgId, inviteId))
  handle('org.invites', async () => orgs.invites())
  handle('org.accept', async (inviteId) => orgs.accept(inviteId))
  handle('org.setRole', async (orgId, account, role) => orgs.setRole(orgId, account, role))
  handle('org.removeMember', async (orgId, account) => orgs.removeMember(orgId, account))
  handle('org.leave', async (orgId) => orgs.leave(orgId))
  handle('org.createTeam', async (orgId, name) => orgs.createTeam(orgId, name))
  handle('org.deleteTeam', async (orgId, teamId) => orgs.deleteTeam(orgId, teamId))
  handle('org.setTeamMember', async (orgId, teamId, account, on) => orgs.setTeamMember(orgId, teamId, account, on))
  handle('org.moveProject', async (projectId, orgId, teamId) => orgs.moveProject(projectId, orgId, teamId))
  handle('org.createRecovery', async (orgId) => orgs.createRecovery(orgId))
  handle('org.confirmRecovery', async (orgId, check) => orgs.confirmRecovery(orgId, check))
}
