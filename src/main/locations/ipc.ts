// IPC und Hintergrunddienste für Arbeitsorte. Wird in src/main/index.ts aufgerufen.
import { emitUi } from '../bus'
import { handle } from '../ipc/handle'
import { dockerStatus, listContainers, listImages, loginMountCandidates, pullImage, startContainer } from './docker'
import { checkLocation, createContainerFor, ensureFolder, lastCheck, listSshHosts, setProjectLocation } from './service'

export function registerLocationsIpc(): void {
  handle('locations.sshHosts', () => listSshHosts())
  handle('locations.dockerStatus', () => dockerStatus())
  handle('locations.dockerImages', () => listImages())
  handle('locations.dockerContainers', () => listContainers())
  handle('locations.dockerPull', (image) => pullImage(image))
  handle('locations.dockerCreate', (projectId, image, opts) => createContainerFor(projectId, image, { mountLogins: opts?.mountLogins === true }))
  handle('locations.loginMounts', async () => loginMountCandidates())
  handle('locations.dockerStart', (container) => startContainer(container))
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
