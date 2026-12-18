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
  /** Docker: CLIs, deren Login read-only eingehängt ist (z. B. ['codex']). */
  logins?: string[]
  /** SSH: Harness-Status am Ziel (installiert, Version, angemeldet?) – nur lesend ermittelt. */
  harnesses?: RemoteHarnessStatus[]
  checkedAt: string
}

/** Harness am entfernten Ort. loggedIn null = unbekannt. */
export interface RemoteHarnessStatus {
  harness: 'claude-code' | 'codex' | 'gemini' | 'opencode' | 'grok'
  installed: boolean
  path: string | null
  version: string | null
  loggedIn: boolean | null
  /** Hinweis in einem Satz (z. B. „Login vermutlich abgelaufen“). */
  detail: string | null
}

/** Login-Datei, die auf Wunsch read-only in einen Container eingehängt wird. */
export interface DockerLoginMount {
  cli: 'codex' | 'claude' | 'gemini' | 'opencode'
  hostPath: string
  containerPath: string
  exists: boolean
  note: string | null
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
  /** Von der App angelegt, das Projekt gibt es aber nicht mehr. */
  orphan?: boolean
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
  'locations.dockerCreate': (projectId: string, image: string, opts?: { mountLogins?: boolean }) => Promise<DockerContainer>
  /** Welche Login-Dateien sich read-only einhängen ließen (nur lesend, für den Haken im Ortsdialog). */
  'locations.loginMounts': () => Promise<DockerLoginMount[]>
  'locations.dockerStart': (container: string) => Promise<void>
  /** Von der App angelegten Container entfernen (nur nach Rückfrage in der Oberfläche). */
  'locations.dockerRemove': (container: string) => Promise<void>
  /** Ort prüfen (erreichbar, CLIs, Ordner); Ergebnis wird gemerkt. */
  'locations.check': (projectId: string, location: string) => Promise<LocationCheck>
  'locations.lastCheck': (projectId: string, location: string) => Promise<LocationCheck | null>
  /** Arbeitsordner am SSH-Ziel anlegen (mkdir -p), danach erneut prüfen. */
  'locations.ensureFolder': (projectId: string, location: string) => Promise<LocationCheck>
  /** Project.location setzen. */
  'locations.set': (projectId: string, location: string) => Promise<Project>
}
