// IPC-Kanäle und Typen für Phase 3: Arbeitsorte Docker und SSH.
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
import type { Project } from '../types'

/** Project.location: 'local' | 'docker:<container>' | 'ssh:<host>' */
export type LocationKind = 'local' | 'docker' | 'ssh'

/** Ergebnis der Prüfung eines Arbeitsorts. */
export interface LocationCheck {
  location: string
  /** Erreichbar, Ordner da und mindestens eine CLI gefunden. */
  ok: boolean
  reachable: boolean
  /** Fehler oder Hinweis in einem Satz. */
  detail: string | null
  /** Gefundene CLIs am Ort (id = Programmname, z. B. claude). Login wird nicht geprüft. */
  clis: { id: string; path: string }[]
  folder: 'exists' | 'missing' | 'unknown'
  folderPath: string
  writable: boolean
  os: string | null
  /** Docker: Container läuft / Projektordner per Bind-Mount sichtbar. */
  running?: boolean
  mounted?: boolean
  image?: string | null
  checkedAt: string
}

export interface SshHostOption {
  /** Wert für ssh:<host> */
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
}

export interface LocationsApi {
  /** Hosts aus ~/.ssh/config (ohne Muster) und Tailscale-Geräte. */
  'locations.sshHosts': () => Promise<SshHostOption[]>
  'locations.dockerStatus': () => Promise<DockerStatus>
  'locations.dockerImages': () => Promise<DockerImage[]>
  'locations.dockerContainers': () => Promise<DockerContainer[]>
  /** Image ziehen – nur auf ausdrücklichen Klick. */
  'locations.dockerPull': (image: string) => Promise<{ ok: boolean; detail: string }>
  /** Container für das Projekt aus einem lokal vorhandenen Image anlegen und starten. */
  'locations.dockerCreate': (projectId: string, image: string) => Promise<DockerContainer>
  'locations.dockerStart': (container: string) => Promise<void>
  /** Ort prüfen (erreichbar, CLIs, Ordner); Ergebnis wird gemerkt. */
  'locations.check': (projectId: string, location: string) => Promise<LocationCheck>
  'locations.lastCheck': (projectId: string, location: string) => Promise<LocationCheck | null>
  /** Arbeitsordner am SSH-Ziel anlegen (mkdir -p), danach erneut prüfen. */
  'locations.ensureFolder': (projectId: string, location: string) => Promise<LocationCheck>
  /** Project.location setzen. */
  'locations.set': (projectId: string, location: string) => Promise<Project>
}
