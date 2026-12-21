// IPC für Teilen, Links, Abo und Organisationen (share.*, billing.*, org.*). Alles läuft über die Sync-Engine:
// bei „Nur lokal“ gibt es keinen Netzverkehr (share.get liefert dann scope 'local', Listen sind leer).
import { openExternal } from '../external'
import { emitUi, internal } from '../bus'
import type { UiEvent } from '@shared/types'
import type { RenderedPage } from '@shared/api/share'
import { getCtx, getRepo } from '../context'
import { handle } from '../ipc/handle'
import { BillingService } from './billing'
import { setArtifactGuard, setCommentAuthority } from './artifact-guard'
import { blockedHarnesses } from './harness-policy'
import type { SyncEngine } from './engine'
import { takeIncomingLink } from '../app-link'
import { importLink } from './link-import'
import { LinkService } from './links'
import { renderArtifactPage } from './links-render'
import { countLocalFiles } from './local-files'
import { OrgService } from './orgs'
import { SHARE_COUNT, SHARE_THRESHOLD } from './org-shares'
import { orgKitHtml, saveKitPdf } from './recovery-kit'
import { ShareService } from './share'
import { ShareBadges } from './share-badges'
import { isPieceKind, listPieces, pieceOption, pieceRelease, pieceStart, type PieceDeps } from './pieces'
import { moveArtifact } from '../hub/library-browse'
import { moveDoc } from '../hub/docs'
import { moveLooseThread } from '../projects/move-thread'
import { ensureInbox } from '../threads/inbox'
import { INBOX_PROJECT_ID } from '@shared/types'

export function registerShareIpc(e: SyncEngine): void {
  const repo = getRepo()
  // Eigene Änderungen am Teilen: Teilen-Symbole beim nächsten Abruf frisch bauen
  let badges: ShareBadges | null = null
  const emit = (): void => {
    badges?.forget()
    emitUi({ type: 'share.updated' })
  }
  const share = new ShareService(e, { repo, emit })
  const links = new LinkService(e, repo, emit, getCtx().dataDir, renderArtifactPage)
  share.links = links
  const orgs = new OrgService(e, share, repo, emit)
  const billing = new BillingService(e, (url) => openExternal(url))
  badges = new ShareBadges({
    ready: () => e.phase() === 'ready',
    spaceList: () => e.spaceList(),
    refreshSpaces: () => e.refreshSpaces(),
    projectIdsIn: (spaceId) => e.objectRowsIn(spaceId).filter((r) => r.active && r.local_kind === 'project').map((r) => r.local_id),
    members: (spaceId) => share.members(spaceId),
    me: () => e.me(),
    orgNames: async () => Object.fromEntries((await orgs.list()).map((o) => [o.id, o.locked ? null : o.name]))
  })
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
  // Einzelne Stücke: eigene Hülle je Stück (pieces.ts), geteilt wie ein Projekt
  const pieces: PieceDeps = {
    repo,
    dataDir: getCtx().dataDir,
    moves: {
      artifact: (id, pid) => {
        if (pid === INBOX_PROJECT_ID) ensureInbox()
        // Verschieben löst sonst die Bindung an den Thread, aus dem das Artefakt kam – beim Einzeln-Teilen bleibt sie
        const thread = (repo.db.prepare('SELECT thread_id FROM artifacts WHERE id = ?').get(id) as { thread_id: string | null } | undefined)?.thread_id ?? null
        moveArtifact(id, pid)
        if (thread) repo.db.prepare('UPDATE artifacts SET thread_id = ? WHERE id = ?').run(thread, id)
      },
      doc: (id, pid) => {
        if (pid === INBOX_PROJECT_ID) ensureInbox()
        moveDoc(id, pid)
      },
      thread: (id, pid) => moveLooseThread(id, pid)
    },
    scope: async (projectId) => (await share.get(projectId)).scope,
    synced: (projectId) => !!e.objectRow(projectId),
    changed: () => {
      emitUi({ type: 'projects.changed' })
      emit()
    }
  }
  const kindOf = (k: unknown) => {
    if (!isPieceKind(k)) throw new Error('Unbekannte Art')
    return k
  }
  handle('share.pieces', async () => listPieces(repo))
  handle('share.pieceOption', async (kind, itemId) => pieceOption(pieces, kindOf(kind), String(itemId)))
  handle('share.pieceStart', async (kind, itemId) => {
    if (e.phase() !== 'ready') throw new Error('Erst Speicherort und Schlüssel einrichten')
    return pieceStart(pieces, kindOf(kind), String(itemId))
  })
  handle('share.pieceRelease', async (projectId) => pieceRelease(pieces, String(projectId)))
  // Ohne Netz oder bei „Nur Speicher“ einfach keine Symbole statt Fehler-Toasts
  handle('share.badges', async () => badges!.get().catch(() => ({})))
  handle('share.waiting', async () => orgs.waiting())
  handle('share.localFiles', async (projectId, threadId) => countLocalFiles(repo, projectId, threadId ?? null))
  handle('share.blockedHarnesses', async (projectId) => blockedHarnesses(repo, projectId))
  handle('share.lostAccess', async (projectId) => e.lostAccess(projectId))
  handle('share.keepLocal', async (projectId) => {
    const ok = await e.keepLocal(projectId)
    if (ok) emit()
    return ok
  })
  handle('share.linkCreate', async (projectId, days, target, password, options) =>
    links.create(projectId, days, target ?? null, typeof password === 'string' ? password : null, {
      follow: options?.follow === true,
      rendered: renderedOf(options?.rendered)
    })
  )
  handle('share.artifactLinkInfo', async (artifactId) => links.artifactInfo(String(artifactId)))
  handle('share.linkFollowDue', async (artifactId) => links.followDue(String(artifactId)))
  handle('share.linkFollowRendered', async (artifactId, rendered) => {
    const r = renderedOf(rendered)
    return r ? links.followRendered(String(artifactId), r) : 0
  })
  // „Link folgt der neuesten Version“: nach Änderungen (gebündelt) folgende Links prüfen und neu hochladen
  let followTimer: ReturnType<typeof setTimeout> | null = null
  internal.on('ui', (ev: UiEvent) => {
    if (ev.type !== 'project.updated' || followTimer) return
    followTimer = setTimeout(() => {
      followTimer = null
      if (e.phase() === 'ready') void links.followChanges()
    }, 4000)
  })
  handle('share.linkTargets', async (projectId) => links.targets(projectId))
  handle('share.artifactRights', async (projectId, artifact) => share.artifactRights(projectId, artifact))
  handle('share.setArtifactRight', async (projectId, artifact, account, role) => share.setArtifactRight(projectId, artifact, account, role))
  handle('share.artifactAccess', async (projectId, artifact) => share.artifactAccess(projectId, artifact))
  // Speichern gesperrter Artefakte lokal verhindern (Stand des letzten Abgleichs; der Server setzt es ohnehin durch)
  setArtifactGuard((projectId, doc) => e.lockedDocs(projectId).get(doc) ?? null)
  // Kommentare: eigenes Konto und ob fremde gelöscht werden dürfen (Besitzer/Admin)
  setCommentAuthority((projectId) => e.commentAuthority(projectId))
  handle('share.linkRefresh', async (linkId, rendered) => links.refresh(linkId, renderedOf(rendered)))
  handle('share.linkDelete', async (linkId) => links.remove(linkId))
  handle('share.linkSetExpiry', async (linkId, days) => links.setExpiry(linkId, days))
  // ohne Konto/Speicherort möglich: legt nur lokal ein Projekt an
  handle('share.takeIncomingLink', async () => takeIncomingLink())
  handle('share.linkImport', async (url, password) => {
    if (typeof url !== 'string') throw new Error('Adresse fehlt')
    const r = await importLink(repo, getCtx().dataDir, url, typeof password === 'string' && password ? password : null)
    if (r.status === 'imported') {
      repo.addEvent('project.created', { name: r.title, importedFrom: 'link' }, r.projectId)
      emitUi({ type: 'projects.changed' })
    }
    return r
  })

  handle('billing.get', async () => billing.get())
  handle('billing.checkout', async (tier, interval, seats) => billing.checkout(tier, interval, seats))
  handle('billing.portal', async () => billing.portal())
  handle('billing.invoices', async () => billing.invoices())
  handle('billing.setSeats', async (seats) => billing.setSeats(seats))
  handle('billing.cancelAtPeriodEnd', async (cancel) => billing.cancelAtPeriodEnd(cancel === true))
  handle('billing.openInvoice', async (url) => billing.openInvoice(url))
  handle('billing.account', async (section) => billing.account(section ?? null))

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
  handle('org.confirmRecovery', async (orgId, check, part) => orgs.confirmRecovery(orgId, check, part ?? undefined))
  handle('org.splitRecovery', async (orgId) => orgs.splitRecovery(orgId))
  handle('org.restoreRecovery', async (orgId, parts) => orgs.restoreRecovery(orgId, parts))
  handle('org.restoreRecoveryWords', async (orgId, words) => orgs.restoreRecoveryWords(orgId, words))
  // Kit nur während des Einrichtens: part null = die 24 Wörter, sonst Teil 0–2
  handle('org.saveRecoveryPdf', async (orgId, part) => {
    const words = part === null ? orgs.recoveryWords(orgId) : orgs.recoveryPart(orgId, part)?.words
    if (!words) throw new Error('Das Kit gibt es nur während des Einrichtens')
    const name = (await orgs.get(orgId)).name
    const p = part === null ? null : { number: part + 1, of: SHARE_COUNT, needed: SHARE_THRESHOLD, tag: orgs.recoveryPart(orgId, part)!.tag }
    const file = p ? `Notfall-Zugang-Teil-${p.number}.pdf` : 'Notfall-Zugang.pdf'
    return saveKitPdf(orgKitHtml(name, words, p), 'Notfall-Zugang sichern', file)
  })
}

/** Erfasster Stand aus der Oberfläche: nur Text und Zeitpunkt, sonst nichts (null = keiner) */
function renderedOf(v: unknown): RenderedPage | null {
  const r = v as { html?: unknown; at?: unknown } | null | undefined
  return r && typeof r === 'object' && typeof r.html === 'string' && typeof r.at === 'string' ? { html: r.html, at: r.at } : null
}
