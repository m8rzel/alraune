// IPC and background services for the library, docs, scheduled tasks, connectors. Called in src/main/index.ts.
import { BrowserWindow, clipboard, ClipboardItem, dialog, nativeImage, safeStorage, shell } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { handle } from '../ipc/handle'
import { t } from '@shared/i18n'
import type { BrowserEngine } from '@shared/browser-engine'
import { CONNECTOR_SETUP_BROWSER_KEY } from '@shared/connector-setup'
import { getRepo } from '../context'
import { PAGE_PIN_BOARD } from '@shared/api/hub'
import { addBoardsFromVersion, addDesignComment, changeDesignFromApp, listVersionsDescribed, designChatTarget, designExportBase, resendDesignComment, sendDesignDrafts, getDesignOrNull, requestBoard, readBoardHtml, convertToDesign } from './design'
import { exportBoardPng } from './design-pdf'
import { applyImport, scanImportCandidates } from './connector-import'
import { installFromCatalog, searchCatalog } from './connector-catalog'
import { addPasted, applyConnectorUpdate, connectorUpdates, readPaste } from './connector-paste'
import { startConnectorSetup } from './connector-setup-start'
import { getClientMetadataUrl, needsRefresh, refreshConnectorToken, setClientMetadataUrl, setOAuthUrlOpener, signOutConnector } from './connector-oauth'
import {
  addConnectorAccount,
  checkConnector,
  connectorsForProject,
  connectorsForPick,
  deleteConnector,
  listConnectors,
  saveConnector,
  setConnectorDisabledTools,
  setConnectorEnabled,
  confirmConnectorHandoff,
  setConnectorInProject,
  setConnectorInPick,
  setConnectorOffHarnesses,
  setConnectorScope,
  setSecretCipher
} from './connectors'
import {
  addMarketplace,
  addPreviewedSource,
  discardPreview,
  previewSource,
  checkMarketplace,
  importClaudeMarketplaces,
  importClaudePlugins,
  installPlugin,
  listMarketplaces,
  listPlugins,
  marketplaceCatalog,
  marketplaceRemovalInfo,
  pluginsForPick,
  removeMarketplace,
  scanClaudeMarketplaces,
  scanClaudePlugins,
  setPluginEnabled,
  setPluginInPick,
  setPluginOffHarnesses,
  uninstallPlugin,
  updateMarketplace,
  updatePlugin
} from './plugins'
import { installSourceConnector, installSourceSkill, listSourceConnectors, listSourceSkills } from './sources'
import { deleteSkill, getSkill, importSkills, listSkills, saveSkill, scanSkillSources, setSkillEnabled, setSkillInPick, setSkillOffHarnesses, skillsForPick } from './skills'
import { artifactRestriction } from '../sync/artifact-guard'
import { addDocComment, createDoc, deleteDoc, deleteDocComment, editDocComment, moveDoc, listDocComments, listDocs, listDocVersions, replyDocComment, resolveDocComment, restoreDoc, saveDoc, sendDocComment } from './docs'
import {
  addComment,
  importFile,
  importLink,
  listComments,
  listHubArtifacts,
  resolveComment,
  editComment,
  deleteComment,
  replyComment,
  addPageComment,
  discardDraft,
  restoreVersion,
  setSource,
  uploadVersion,
  versionPreview,
  pdfData,
  getHubArtifact
} from './library'
import {
  clipboardPayload,
  deleteArtifact,
  duplicateArtifact,
  listLibraryItems,
  moveArtifact,
  renameArtifact,
  revealPath,
  searchLibraryText,
  setImageThumbnailer
} from './library-browse'
import { artifactCardInfo } from './artifact-card'
import { renderedThumbnail } from './thumbnail-render'
import { askSavePath, downloadFileName, downloadToProjectFolder, projectZip, projectZipName, writeDownload } from './download'
import { DOWNLOAD_FORMATS } from '@shared/download'
import { previewSizes, resizable, saveSizes } from '../cad/sizes'
import { getLibraryPrefs, importLocalLibraryPrefs, setLibraryFolder, setLibraryPin } from './library-prefs'
import { listSchedules } from './scheduler'
import { deleteScheduleOn, moveSchedule, runScheduleOn, saveScheduleOn, scheduleDevices, scheduleHost, setScheduleEnabledOn } from './schedule-devices'
import { adoptWorkdirArtifactAny, listWorkdirArtifactsAny } from './workdir-remote'

/** Encrypt connector values via the keychain (safeStorage). */
function installSafeStorageCipher(): void {
  setSecretCipher({
    encrypt(plain) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error(t('Encryption is not available. Values cannot be stored securely'))
      return 'ss:' + safeStorage.encryptString(plain).toString('base64')
    },
    decrypt(stored) {
      if (!stored.startsWith('ss:')) throw new Error(t('Unknown storage format'))
      return safeStorage.decryptString(Buffer.from(stored.slice(3), 'base64'))
    }
  })
}

export function registerHubIpc(): void {
  installSafeStorageCipher()
  // OAuth sign-in in the user's default browser (http/https only)
  setOAuthUrlOpener(async (url) => {
    if (!/^https?:\/\//i.test(url)) throw new Error(t('Sign-in page has no http(s) address'))
    await shell.openExternal(url)
  })

  // ---------- Library ----------
  handle('hub.artifacts.list', (projectId) => listHubArtifacts(projectId))
  handle('hub.artifacts.pickFile', async (opts) => {
    const win = BrowserWindow.getFocusedWindow()
    const o: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      title: opts?.htmlOnly ? t('Choose HTML file') : t('Choose file'),
      filters: opts?.htmlOnly ? [{ name: 'HTML', extensions: ['html', 'htm'] }] : undefined
    }
    const res = win ? await dialog.showOpenDialog(win, o) : await dialog.showOpenDialog(o)
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  handle('hub.artifacts.importFile', (input) => importFile(input))
  handle('hub.artifacts.importLink', (input) => importLink(input))
  handle('hub.artifacts.setSource', (id, source) => setSource(id, source))
  handle('hub.artifacts.versions', (id) => listVersionsDescribed(id))
  handle('hub.artifacts.uploadVersion', (id, filePath, note) => uploadVersion(id, filePath, note, t('You')))
  handle('hub.artifacts.restoreVersion', (id, version) => restoreVersion(id, version, t('You')))
  handle('hub.artifacts.workdirList', (threadId) => listWorkdirArtifactsAny(threadId))
  handle('hub.artifacts.adoptWorkdir', (threadId, relPath) => adoptWorkdirArtifactAny(threadId, relPath))
  handle('hub.artifacts.versionPreview', (id, version) => versionPreview(id, version))
  handle('hub.artifacts.pdfData', (id, version) => pdfData(id, version))
  handle('hub.artifacts.comments', (id) => listComments(id))
  handle('hub.artifacts.comment', (id, body, pin, opts) =>
    pin ? (pin.board === PAGE_PIN_BOARD ? addPageComment(id, body, pin, opts) : addDesignComment(id, body, pin, opts)) : addComment(id, body, undefined, opts)
  )
  handle('hub.artifacts.replyComment', (id, body) => replyComment(id, body))
  handle('hub.artifacts.sendDrafts', (id) => sendDesignDrafts(id))
  handle('hub.artifacts.discardDraft', (id) => discardDraft(id))
  handle('hub.artifacts.resolveComment', (id, resolved) => resolveComment(id, resolved))
  handle('hub.artifacts.editComment', (id, body) => editComment(id, body))
  handle('hub.artifacts.deleteComment', (id) => deleteComment(id))
  handle('hub.artifacts.resendComment', (id) => resendDesignComment(id))
  handle('hub.design.get', (id, version, asDraft) => {
    const v = getDesignOrNull(id, version, !!asDraft)
    // Permissions per artifact: only read/comment → show like an older version (no editing area)
    const locked = v?.current ? artifactRestriction(v.projectId, `design:${id}`) : null
    return v && locked ? { ...v, current: false, locked } : v
  })
  handle('hub.design.change', (id, change, note) => changeDesignFromApp(id, change, note, t('You')))
  handle('hub.design.convert', (id) => {
    convertToDesign(id, t('You'))
    return getHubArtifact(id)
  })
  handle('hub.design.boardHtml', (id, boardId, version) => readBoardHtml(id, boardId, version))
  handle('hub.design.addFromVersion', (id, version) => addBoardsFromVersion(id, version, t('You')))
  handle('hub.design.requestBoard', (id, input) => requestBoard(id, input))
  handle('hub.design.chatTarget', (id) => designChatTarget(id))
  handle('hub.design.exportBoard', async (id, boardId, version) => {
    const d = getDesignOrNull(id, version, true) // also the page of an old draft
    const b = d?.manifest.boards.find((x) => x.id === boardId)
    if (!d || !b) throw new Error(t('Board not found'))
    const win = BrowserWindow.getFocusedWindow()
    const o: Electron.SaveDialogOptions = { title: t('Export board as PNG'), defaultPath: `${designExportBase(d.title)} – ${designExportBase(b.name)}${d.current ? '' : ` v${d.version}`}.png`, filters: [{ name: 'PNG', extensions: ['png'] }] }
    const res = win ? await dialog.showSaveDialog(win, o) : await dialog.showSaveDialog(o)
    if (res.canceled || !res.filePath) return null
    return exportBoardPng(id, boardId, res.filePath, d.version)
  })

  // Block 5: library with preview, search, actions
  setImageThumbnailer((src, dest, width) => {
    const img = nativeImage.createFromPath(src)
    if (img.isEmpty()) return false
    const { width: w } = img.getSize()
    const out = w > width ? img.resize({ width, quality: 'good' }) : img
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, out.toPNG())
    return true
  })
  handle('hub.artifacts.library', () => listLibraryItems())
  handle('hub.artifacts.searchText', (query) => searchLibraryText(query))
  // Thumbnail of every kind (rendered and cached); images scaled down as before
  handle('hub.artifacts.thumbnail', (id, version, changed) => renderedThumbnail(id, version, changed === true))
  handle('hub.artifacts.card', (id) => artifactCardInfo(id))
  handle('hub.models.resizable', (id) => resizable(id))
  handle('hub.models.previewSizes', (id, sizes) => previewSizes(id, sizes))
  handle('hub.models.saveSizes', (id, sizes) => saveSizes(id, sizes, t('You')))
  handle('hub.artifacts.rename', (id, title) => renameArtifact(id, title))
  handle('hub.artifacts.delete', (id) => deleteArtifact(id))
  handle('hub.artifacts.download', async (id, format, opts) => {
    if (opts?.toProjectFolder) return downloadToProjectFolder(id, format ?? undefined, opts.version)
    if (!format || !DOWNLOAD_FORMATS.includes(format)) throw new Error(t('Unknown format'))
    const dest = await askSavePath(t('Download'), downloadFileName(id, format, opts?.version))
    if (!dest) return null
    return writeDownload(id, format, dest, opts?.version)
  })
  handle('hub.projects.downloadZip', async (projectId) => {
    // Ask first, then pack: a cancelled dialog costs no work
    const win = BrowserWindow.getFocusedWindow()
    const o: Electron.SaveDialogOptions = { title: t('Download project as ZIP'), defaultPath: projectZipName(projectId), filters: [{ name: 'ZIP', extensions: ['zip'] }] }
    const res = win ? await dialog.showSaveDialog(win, o) : await dialog.showSaveDialog(o)
    if (res.canceled || !res.filePath) return null
    writeFileSync(res.filePath, projectZip(projectId).data)
    return res.filePath
  })
  handle('hub.artifacts.copy', async (id) => {
    const p = clipboardPayload(id)
    if (p.kind === 'image') {
      const img = nativeImage.createFromPath(p.file)
      if (img.isEmpty()) throw new Error(t('Image cannot be read'))
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' }) })])
    } else await clipboard.writeText(p.text)
    return p.kind
  })
  handle('hub.artifacts.reveal', (id) => {
    shell.showItemInFolder(revealPath(id))
  })
  handle('hub.artifacts.move', (id, projectId) => moveArtifact(id, projectId))
  handle('hub.artifacts.duplicate', (id) => duplicateArtifact(id))
  handle('hub.library.prefs', () => getLibraryPrefs())
  handle('hub.library.setPin', (key, pin) => setLibraryPin(key, pin))
  handle('hub.library.setFolder', (key, folder) => setLibraryFolder(key, folder))
  handle('hub.library.importLocal', (input) => importLocalLibraryPrefs(input))

  // ---------- Docs ----------
  handle('hub.docs.list', (projectId) => listDocs(projectId))
  handle('hub.docs.create', (projectId, title) => createDoc(projectId, title))
  handle('hub.docs.save', (docId, patch) => saveDoc(docId, patch))
  handle('hub.docs.versions', (docId) => listDocVersions(docId))
  handle('hub.docs.restore', (docId, version) => restoreDoc(docId, version))
  handle('hub.docs.comments', (docId) => listDocComments(docId))
  handle('hub.docs.comment', (input) => addDocComment(input))
  handle('hub.docs.resolveComment', (id, resolved) => resolveDocComment(id, resolved))
  handle('hub.docs.sendComment', (id, threadId) => sendDocComment(id, threadId))
  handle('hub.docs.replyComment', (id, body) => replyDocComment(id, body))
  handle('hub.docs.editComment', (id, body) => editDocComment(id, body))
  handle('hub.docs.deleteComment', (id) => deleteDocComment(id))
  handle('hub.docs.delete', (docId) => deleteDoc(docId))
  handle('hub.docs.move', (docId, projectId) => moveDoc(docId, projectId))

  // ---------- Scheduled tasks ----------
  handle('hub.schedules.list', (projectId) => listSchedules(projectId))
  handle('hub.schedules.host', () => scheduleHost())
  handle('hub.schedules.devices', () => scheduleDevices())
  handle('hub.schedules.save', (input, deviceId) => saveScheduleOn(deviceId, input))
  handle('hub.schedules.setEnabled', (id, enabled, deviceId) => setScheduleEnabledOn(deviceId, id, enabled))
  handle('hub.schedules.runNow', (id, deviceId) => runScheduleOn(deviceId, id))
  handle('hub.schedules.move', (input, from, to) => moveSchedule(input, from, to))
  handle('hub.schedules.delete', async (id, deviceId) => {
    await deleteScheduleOn(deviceId, id)
  })

  // ---------- Connectors ----------
  handle('hub.connectors.list', () => listConnectors())
  handle('hub.connectors.save', (input) => saveConnector(input)) // origin: added by the user
  handle('hub.connectors.addAccount', (input) => addConnectorAccount(input))
  handle('hub.connectors.setupWithAgent', (input) => startConnectorSetup(input))
  handle('hub.connectors.setupBrowser', () => getRepo().getSetting<BrowserEngine | null>(CONNECTOR_SETUP_BROWSER_KEY, null))
  handle('hub.connectors.pasteRead', (text) => readPaste(text))
  handle('hub.connectors.pasteAdd', (input) => addPasted(input))
  handle('hub.connectors.updates', () => connectorUpdates())
  handle('hub.connectors.applyUpdate', (id, command) => applyConnectorUpdate(id, command))
  handle('hub.connectors.pickPath', async (kind) => {
    const win = BrowserWindow.getFocusedWindow()
    const o: Electron.OpenDialogOptions = kind === 'file' ? { title: t('Choose file'), properties: ['openFile'] } : { title: t('Choose folder'), properties: ['openDirectory', 'createDirectory'] }
    const res = win ? await dialog.showOpenDialog(win, o) : await dialog.showOpenDialog(o)
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  handle('hub.connectors.setEnabled', (id, enabled) => setConnectorEnabled(id, enabled))
  handle('hub.connectors.check', async (id) => {
    // OAuth: refresh an expired token beforehand (errors end up in the state, the check then shows 401)
    if (needsRefresh(id)) await refreshConnectorToken(id).catch(() => undefined)
    return checkConnector(id)
  })
  handle('hub.connectors.confirmHandoff', (id) => confirmConnectorHandoff(id))
  handle('hub.connectors.importScan', () => scanImportCandidates())
  handle('hub.connectors.importApply', (ids) => applyImport(ids))
  handle('hub.connectors.clientMetadataUrl', () => getClientMetadataUrl())
  handle('hub.connectors.setClientMetadataUrl', (url) => setClientMetadataUrl(url))
  handle('hub.catalog.search', (query, cursor) => searchCatalog(query, cursor))
  handle('hub.catalog.install', (input) => installFromCatalog(input))
  handle('hub.connectors.oauthSignOut', (id) => signOutConnector(id))
  handle('hub.connectors.delete', (id) => {
    deleteConnector(id)
  })
  handle('hub.connectors.setScope', (id, scope, projectIds) => setConnectorScope(id, scope, projectIds ?? []))
  handle('hub.connectors.forProject', (projectId) => connectorsForProject(projectId))
  handle('hub.connectors.setDisabledTools', (id, tools) => setConnectorDisabledTools(id, tools))
  handle('hub.connectors.setOffHarnesses', (id, harnesses) => setConnectorOffHarnesses(id, harnesses))
  handle('hub.skills.list', () => listSkills())
  handle('hub.skills.get', (name) => getSkill(name))
  handle('hub.skills.save', (input) => saveSkill(input))
  handle('hub.skills.setEnabled', (name, enabled) => setSkillEnabled(name, enabled))
  handle('hub.skills.setOffHarnesses', (name, harnesses) => setSkillOffHarnesses(name, harnesses))
  handle('hub.skills.delete', (name) => deleteSkill(name))
  handle('hub.skills.scan', () => scanSkillSources())
  handle('hub.skills.import', (paths) => importSkills(paths))
  handle('hub.skills.forPick', (pick) => skillsForPick(pick))
  handle('hub.plugins.list', () => listPlugins())
  handle('hub.plugins.setEnabled', (id, enabled) => setPluginEnabled(id, enabled))
  handle('hub.plugins.setOffHarnesses', (id, harnesses) => setPluginOffHarnesses(id, harnesses))
  handle('hub.plugins.uninstall', (id) => uninstallPlugin(id))
  handle('hub.plugins.install', (marketplace, name, confirmedCommand) => installPlugin(marketplace, name, confirmedCommand))
  handle('hub.plugins.scanClaude', () => scanClaudePlugins())
  handle('hub.plugins.importClaude', (ids) => importClaudePlugins(ids))
  handle('hub.plugins.forPick', (pick) => pluginsForPick(pick))
  handle('hub.plugins.setForPick', (pick, id, on) => setPluginInPick(pick, id, on))
  handle('hub.marketplaces.list', () => listMarketplaces())
  handle('hub.marketplaces.add', (input) => addMarketplace(input))
  handle('hub.sources.preview', (input) => previewSource(input))
  handle('hub.sources.add', (token) => addPreviewedSource(token))
  handle('hub.sources.discard', (token) => discardPreview(token))
  handle('hub.sources.skills', () => listSourceSkills())
  handle('hub.sources.installSkill', (source, name) => installSourceSkill(source, name))
  handle('hub.sources.connectors', () => listSourceConnectors())
  handle('hub.sources.installConnector', (source, name) => installSourceConnector(source, name))
  handle('hub.marketplaces.update', (name) => updateMarketplace(name))
  handle('hub.marketplaces.remove', (name) => removeMarketplace(name))
  handle('hub.marketplaces.check', (name) => checkMarketplace(name))
  handle('hub.marketplaces.removalInfo', (name) => marketplaceRemovalInfo(name))
  handle('hub.plugins.update', (id, confirmedCommand) => updatePlugin(id, confirmedCommand))
  handle('hub.marketplaces.catalog', (name) => marketplaceCatalog(name))
  handle('hub.marketplaces.scanClaude', () => scanClaudeMarketplaces())
  handle('hub.marketplaces.importClaude', (names) => importClaudeMarketplaces(names))
  handle('hub.skills.setForPick', (pick, name, on) => setSkillInPick(pick, name, on))
  handle('hub.connectors.forPick', (pick) => connectorsForPick(pick))
  handle('hub.connectors.setForPick', (pick, id, on) => setConnectorInPick(pick, id, on))
  handle('hub.connectors.setForProject', (id, projectId, on) => setConnectorInProject(id, projectId, on))
}
