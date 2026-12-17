// GitHub über die vorhandene gh-CLI des Nutzers: Repos auflisten, klonen, an ein Projekt binden.
// Leitstand meldet nie selbst an, legt keine Repos auf GitHub an und pusht hier nichts.

import type { Project } from '../types'

export interface GithubStatus {
  /** gh gefunden */
  installed: boolean
  /** gh auth status erfolgreich */
  loggedIn: boolean
  /** angemeldetes Konto, wenn bekannt */
  account: string | null
  /** Hinweis für die Oberfläche (z. B. Befehl zum Anmelden) */
  hint: string | null
}

export interface GithubRepo {
  /** owner/name */
  nameWithOwner: string
  description: string | null
  isPrivate: boolean
  isFork: boolean
  updatedAt: string | null
  url: string
  /** Standard-Branch, wenn gh ihn liefert */
  defaultBranch: string | null
}

export interface GithubBinding {
  /** Projektordner ist ein Git-Repo */
  isRepo: boolean
  /** GitHub-Remote (origin bevorzugt) */
  remote: { name: string; url: string; nameWithOwner: string | null } | null
}

export interface GithubApi {
  'github.status': () => GithubStatus
  /** Eigene Repos und die der Organisationen (nur lesend). owner leer = eigenes Konto. */
  'github.repos': (owner?: string | null) => GithubRepo[]
  /** Organisationen des Kontos (für die Auswahl in der Liste). */
  'github.owners': () => string[]
  /** Klont nach <parentDir>/<name> (bricht ab, wenn der Ordner schon existiert) und legt das Projekt an. */
  'github.clone': (nameWithOwner: string, parentDir: string, color?: string | null) => Project
  /** GitHub-Anbindung des Projektordners. */
  'github.binding': (projectId: string) => GithubBinding
  /** Trägt das GitHub-Repo als Remote ein (origin, oder „github“ neben fremdem origin; nur lokal, nichts gepusht). */
  'github.bind': (projectId: string, nameWithOwner: string) => GithubBinding
  /** Vorschlag für den Zielordner beim Klonen (Elternordner bekannter Projekte, sonst ~/Projekte bzw. ~). */
  'github.defaultCloneDir': () => string
}
