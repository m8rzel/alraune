// Share an artifact from the phone: which files and which link there are, build a file in a temporary folder, create the
// read link. The same exports and links as in the app's own menus (hub/download.ts, sync/links.ts).
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DOWNLOAD_FORMATS, downloadOptions, type DownloadFormat } from '@shared/download'
import type { ArtifactLinkInfo, LinkTarget, ProjectShare, ShareLink } from '@shared/api/share'
import type { SyncStatus } from '@shared/api/sync'
import type { ArtifactVersion, HubArtifact } from '@shared/api/hub'
import { INBOX_PROJECT_ID, type Artifact } from '@shared/types'
import { t } from '@shared/i18n'

/** Expiry of links made on the phone, like the default in the app */
export const PHONE_LINK_DAYS = 7
/** A link this close to its end is not handed out again */
const MIN_LEFT_MS = 24 * 60 * 60_000

export interface PhoneShareOptions {
  formats: { format: string; label: string; description: string }[]
  /** blocked: why there is no link (null = possible); external: the artifact is itself a link; days: how long a new one lasts; live: goes out without the page's live data */
  link: { blocked: string | null; external: boolean; days: number; live: boolean }
}

export interface PhoneShareLink {
  url: string
  /** null = no expiry */
  expiresAt: string | null
}

export interface PhoneFile {
  file: string
  name: string
  /** Remove the file again */
  dispose: () => void
}

export interface ArtifactShareRemote {
  options: (artifactId: string) => Promise<PhoneShareOptions>
  link: (artifactId: string) => Promise<PhoneShareLink>
  file: (artifactId: string, format: string, version?: number) => Promise<PhoneFile>
}

export interface ArtifactShareDeps {
  /** Throws if it does not exist */
  artifact: (id: string) => HubArtifact
  /** Handlers of the app (localHandler): sharing checks roles and rights itself */
  handler: (channel: string) => ((...args: unknown[]) => unknown) | null
  fileName: (id: string, format: DownloadFormat, version?: number) => string
  write: (id: string, format: DownloadFormat, dest: string, version?: number) => Promise<string>
  now?: () => number
}

export function createArtifactShare(d: ArtifactShareDeps): ArtifactShareRemote {
  const now = d.now ?? Date.now
  const call = async <T>(channel: string, ...args: unknown[]): Promise<T> => {
    const fn = d.handler(channel)
    if (!fn) throw new Error(t('{channel} isn’t available on this Mac right now', { channel }))
    return (await fn(...args)) as T
  }
  /** An artifact that is only an address needs no read link */
  const webAddress = (a: Artifact): string | null => (a.kind === 'link' && /^https?:\/\//i.test(a.path) ? a.path : null)

  /** A link of this device that already shows exactly the current version. Others stay as they are: they may be a deliberate snapshot. */
  async function current(a: Artifact, projectId: string): Promise<ShareLink | null> {
    const { links } = await call<ProjectShare>('share.get', projectId)
    const versions = await call<ArtifactVersion[]>('hub.artifacts.versions', a.id)
    const changed = Math.max(0, ...versions.map((v) => Date.parse(v.createdAt) || 0))
    return (
      links.find(
        (l) =>
          l.url &&
          !l.hasPassword &&
          l.target?.id === a.id &&
          (l.target.kind === 'artifact' || l.target.kind === 'design') &&
          (!l.expiresAt || Date.parse(l.expiresAt) - now() > MIN_LEFT_MS) &&
          Date.parse(l.updatedAt) > changed
      ) ?? null
    )
  }

  async function createLink(id: string): Promise<PhoneShareLink> {
    const a = d.artifact(id)
    const address = webAddress(a)
    if (address) return { url: address, expiresAt: null }
    if ((await call<SyncStatus>('sync.status')).phase !== 'ready') throw new Error(t('Set up storage and key first'))
    // Without a project the link hangs on the piece's own shell (sync/pieces.ts), like in the app's link dialog
    const loose = a.projectId === INBOX_PROJECT_ID
    const projectId = loose ? (await call<{ projectId: string }>('share.pieceStart', 'artifact', a.id)).projectId : a.projectId
    try {
      const target: LinkTarget = { kind: 'artifact', id: a.id }
      const l = (loose ? null : await current(a, projectId)) ?? (await call<ShareLink>('share.linkCreate', projectId, PHONE_LINK_DAYS, target, null, { scripts: true }))
      if (!l.url) throw new Error(t('Link not found'))
      return { url: l.url, expiresAt: l.expiresAt }
    } catch (err) {
      // Never shared after all: the artifact goes back to its place (a shell that is already synced stays)
      if (loose) await call('share.pieceRelease', projectId).catch(() => undefined)
      throw err
    }
  }

  /** One link at a time per artifact: a second tap gets the same one */
  const running = new Map<string, Promise<PhoneShareLink>>()

  return {
    async options(id) {
      const a = d.artifact(id)
      const formats = downloadOptions(a.kind, !!a.isDesign, !!a.isModel).map(({ format, label, description }) => ({ format, label, description }))
      const link = { blocked: null as string | null, external: a.kind === 'link', days: PHONE_LINK_DAYS, live: false }
      if (a.kind === 'link') return { formats, link: { ...link, blocked: webAddress(a) ? null : t('This artifact has no web address') } }
      if ((await call<SyncStatus>('sync.status')).phase !== 'ready')
        return { formats, link: { ...link, blocked: t('First set up “Storage & key” in the settings on the Mac') } }
      const info = await call<ArtifactLinkInfo>('share.artifactLinkInfo', id)
      return { formats, link: { ...link, blocked: info.type ? null : (info.reason ?? t('There is no read link for this kind')), live: info.runtime } }
    },
    link(id) {
      const open = running.get(id)
      if (open) return open
      const p = createLink(id).finally(() => running.delete(id))
      running.set(id, p)
      return p
    },
    async file(id, format, version) {
      const a = d.artifact(id)
      const f = DOWNLOAD_FORMATS.find((x) => x === format)
      if (!f || !downloadOptions(a.kind, !!a.isDesign, !!a.isModel).some((o) => o.format === f)) throw new Error(t('This format is not available for this kind'))
      const dir = await mkdtemp(join(tmpdir(), 'alraune-phone-'))
      const dispose = () => void rm(dir, { recursive: true, force: true }).catch(() => undefined)
      try {
        const name = d.fileName(id, f, version)
        return { file: await d.write(id, f, join(dir, name), version), name, dispose }
      } catch (err) {
        dispose()
        throw err
      }
    }
  }
}
