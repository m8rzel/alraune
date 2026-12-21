// IPC für App, Projekte, Memory, Entscheidungen und Artefakte.
import { app, BrowserWindow, dialog } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { answerDecision } from '../services/decisions'
import { createMemoryDoc, saveMemoryDoc } from '../services/memory'
import { handle } from './handle'
import { ensureInbox } from '../threads/inbox'
import { INBOX_PROJECT_ID } from '@shared/types'
import { hullIds, piecesShownIn } from '../sync/pieces'
import { t } from '@shared/i18n'

export function registerCoreIpc(): void {
  handle('app.info', () => ({
    version: app.getVersion(),
    dataDir: getCtx().dataDir,
    deviceName: getCtx().deviceName,
    platform: process.platform
  }))

  // Das eingebaute „Ohne Projekt“ (Chats) erscheint nie in Projektlisten
  // Ohne „Ohne Projekt“ und ohne Hüllen einzeln geteilter Stücke (sync/pieces.ts) – die erscheinen an ihrer alten Stelle
  handle('projects.list', () => {
    const hulls = hullIds(getRepo())
    return getRepo().listProjects().filter((p) => p.id !== INBOX_PROJECT_ID && !hulls.has(p.id))
  })
  handle('inbox.ensure', () => ensureInbox())
  handle('projects.get', (id) => getRepo().getProject(id))
  handle('projects.create', (input) => {
    if (!input.path || !existsSync(input.path) || !statSync(input.path).isDirectory()) {
      throw new Error(t('The selected folder does not exist.'))
    }
    const p = getRepo().createProject({ name: input.name?.trim() || basename(input.path), path: input.path, color: input.color })
    getRepo().addEvent('project.created', { name: p.name, path: p.path }, p.id)
    emitUi({ type: 'projects.changed' })
    return p
  })
  handle('projects.update', (id, patch) => {
    const p = getRepo().updateProject(id, patch)
    emitUi({ type: 'project.updated', projectId: id })
    emitUi({ type: 'projects.changed' })
    return p
  })
  handle('projects.pickFolder', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const opts = { properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>, title: t('Choose project folder') }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })

  handle('memory.list', (projectId) => getRepo().listDocs(projectId, true))
  handle('memory.versions', (docId) => getRepo().listVersions(docId))
  handle('memory.save', (docId, content) => saveMemoryDoc(docId, content, 'user'))
  handle('memory.create', (projectId, title, kind) => createMemoryDoc(projectId, title, kind ?? 'memory'))

  handle('decisions.list', (projectId) => getRepo().listDecisions(projectId))
  handle('decisions.answer', (decisionId, answer) => {
    answerDecision(decisionId, answer)
  })

  // Dazu einzeln geteilte Artefakte, die aus diesem Projekt kamen (liegen in ihrer Hülle, sync/pieces.ts)
  handle('artifacts.list', (projectId) => {
    const repo = getRepo()
    const own = repo.listArtifacts(projectId)
    const loose = piecesShownIn(repo, projectId, 'artifact').flatMap((x) => repo.listArtifacts(x.hull).filter((a) => a.id === x.itemId))
    return loose.length ? [...own, ...loose] : own
  })
  handle('artifacts.url', (artifactId) => `leitstand-artifact://${artifactId}/`)
}
