// IPC and background services for locations. Called in src/main/index.ts.
import { emitUi } from '../bus'
import { handle } from '../ipc/handle'
import { getRepo } from '../context'
import { dockerStatus, listContainers, listImages, loginMountCandidates, pullImage, removeContainer, startContainer } from './docker'
import { checkLocation, createContainerFor, ensureFolder, lastCheck, listSshHosts, setProjectLocation } from './service'
import { t } from '@shared/i18n'

/** Created by the app, its project is deleted and no other project uses it as a location. */
function isOrphan(name: string, leitstandProject: string | null): boolean {
  if (!leitstandProject) return false
  const repo = getRepo()
  if (repo.getProject(leitstandProject)) return false
  return !repo.listProjects(true).some((p) => p.location === `docker:${name}`)
}

export function registerLocationsIpc(): void {
  handle('locations.sshHosts', () => listSshHosts())
  handle('locations.dockerStatus', () => dockerStatus())
  handle('locations.dockerImages', () => listImages())
  handle('locations.dockerContainers', async () =>
    (await listContainers()).map((c) => ({ ...c, orphan: isOrphan(c.name, c.leitstandProject) }))
  )
  handle('locations.dockerPull', (image) => pullImage(image))
  handle('locations.dockerCreate', (projectId, image, opts) => createContainerFor(projectId, image, { mountLogins: opts?.mountLogins === true }))
  handle('locations.loginMounts', async () => loginMountCandidates())
  handle('locations.dockerStart', (container) => startContainer(container))
  handle('locations.dockerRemove', async (container) => {
    // Only orphaned ones: a container still used by a project stays – even if the UI thinks otherwise
    const c = (await listContainers()).find((x) => x.name === container)
    if (!c || !isOrphan(c.name, c.leitstandProject)) throw new Error(t('This container is still needed or does not belong to the app – it stays'))
    await removeContainer(container)
  })
  handle('locations.check', (projectId, location) => checkLocation(projectId, location))
  handle('locations.lastCheck', async (projectId, location) => lastCheck(projectId, location))
  handle('locations.ensureFolder', (projectId, location) => ensureFolder(projectId, location))
  handle('locations.set', async (projectId, location) => {
    const p = setProjectLocation(projectId, location)
    emitUi({ type: 'project.updated', projectId })
    emitUi({ type: 'projects.changed' })
    return p
  })
}
