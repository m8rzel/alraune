// IPC channels and types for phase 3: working locations Docker and SSH.
// Mixed into LeitstandApi (src/shared/ipc.ts).
import type { Project } from '../types'

/** Project.location: 'local' | 'docker:<container>' | 'ssh:<host>' */
export type LocationKind = 'local' | 'docker' | 'ssh'

/** Result of checking a working location. */
export interface LocationCheck {
  location: string
  /** Reachable, folder present and at least one CLI found. */
  ok: boolean
  reachable: boolean
  /** Error or note in one sentence. */
  detail: string | null
  /** CLIs found at the location (id = program name, e.g. claude). Login is not checked. */
  clis: { id: string; path: string }[]
  folder: 'exists' | 'missing' | 'unknown'
  folderPath: string
  writable: boolean
  os: string | null
  /** Docker: container running / project folder visible via bind mount. */
  running?: boolean
  mounted?: boolean
  image?: string | null
  /** Docker: CLIs whose login is mounted read-only (e.g. ['codex']). */
  logins?: string[]
  /** SSH: harness status at the target (installed, version, signed in?) – determined read-only. */
  harnesses?: RemoteHarnessStatus[]
  checkedAt: string
}

/** Harness at the remote location. loggedIn null = unknown. */
export interface RemoteHarnessStatus {
  harness: 'claude-code' | 'codex' | 'gemini' | 'opencode' | 'grok'
  installed: boolean
  path: string | null
  version: string | null
  loggedIn: boolean | null
  /** Note in one sentence (e.g. "Login probably expired"). */
  detail: string | null
}

/** Login file that is mounted read-only into a container on request. */
export interface DockerLoginMount {
  cli: 'codex' | 'claude' | 'gemini' | 'opencode'
  hostPath: string
  containerPath: string
  exists: boolean
  note: string | null
}

export interface SshHostOption {
  /** Value for ssh:<host> */
  host: string
  label: string
  source: 'ssh-config' | 'tailscale'
  online: boolean | null
  os: string | null
}

export interface DockerStatus {
  available: boolean
  version: string | null
  context: string | null
  detail: string | null
}

export interface DockerImage {
  ref: string
  size: string
}

export interface DockerContainer {
  name: string
  image: string
  running: boolean
  status: string
  leitstandProject: string | null
  /** Created by the app, but the project no longer exists. */
  orphan?: boolean
}

export interface LocationsApi {
  /** Hosts from ~/.ssh/config (without patterns) and Tailscale devices. */
  'locations.sshHosts': () => Promise<SshHostOption[]>
  'locations.dockerStatus': () => Promise<DockerStatus>
  'locations.dockerImages': () => Promise<DockerImage[]>
  'locations.dockerContainers': () => Promise<DockerContainer[]>
  /** Pull an image – only on explicit click. */
  'locations.dockerPull': (image: string) => Promise<{ ok: boolean; detail: string }>
  /** Create and start a container for the project from a locally available image. */
  'locations.dockerCreate': (projectId: string, image: string, opts?: { mountLogins?: boolean }) => Promise<DockerContainer>
  /** Which login files could be mounted read-only (read-only check, for the checkbox in the location dialog). */
  'locations.loginMounts': () => Promise<DockerLoginMount[]>
  'locations.dockerStart': (container: string) => Promise<void>
  /** Remove a container created by the app (only after confirmation in the UI). */
  'locations.dockerRemove': (container: string) => Promise<void>
  /** Check a location (reachable, CLIs, folder); the result is remembered. */
  'locations.check': (projectId: string, location: string) => Promise<LocationCheck>
  'locations.lastCheck': (projectId: string, location: string) => Promise<LocationCheck | null>
  /** Create the working folder at the SSH target (mkdir -p), then check again. */
  'locations.ensureFolder': (projectId: string, location: string) => Promise<LocationCheck>
  /** Set Project.location. */
  'locations.set': (projectId: string, location: string) => Promise<Project>
}
