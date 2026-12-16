// IPC-Kanäle und Typen: Login-Zustände der Harnesses (Karte mit Befehl, automatisches Neuprüfen).
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
import type { HarnessId, HarnessInfo } from '../types'

/** Hinweis für eine nicht angemeldete Harness. Leitstand meldet nie selbst an. */
export interface HarnessLoginHint {
  harness: HarnessId
  label: string
  /** Genau dieser Befehl wird im eigenen Terminal ausgeführt, z. B. `opencode auth login`. */
  command: string
  /** Was danach zu tun ist, ein Satz. */
  after: string
  /** true = Harness geht auch ohne Login (z. B. OpenCode mit lokalen Modellen). */
  optional: boolean
}

export interface HarnessRecheckResult {
  list: HarnessInfo[]
  /** Harnesses, deren Erkennung sich geändert hat. */
  changed: HarnessId[]
  /** Harnesses, die gerade angemeldet wurden (vorher Login nötig, jetzt nicht mehr). */
  loggedIn: HarnessId[]
}

export interface HarnessLoginApi {
  /** Login-Hinweise aller installierten, nicht angemeldeten Harnesses (aus dem Cache). */
  'harness.loginHints': () => HarnessLoginHint[]
  /** Nur diese Harnesses neu erkennen (billig, für periodisches Neuprüfen). Meldet harness.updated nur bei Änderung. */
  'harness.recheck': (ids: HarnessId[]) => HarnessRecheckResult
}
