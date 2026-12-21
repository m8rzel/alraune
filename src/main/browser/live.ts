// Laufende Browser-Sitzungen der Agenten für Zuschauer außerhalb des Threads (Chrome-Erweiterung, extension-bridge.ts).
// Ohne Electron, testbar. service.ts meldet jeden Schritt; geschlossene Fenster fallen heraus.
import type { LiveBrowserSession, LiveStep } from '@shared/extension-bridge'

const MAX_STEPS = 20
const MAX_THUMBS = 4

const sessions = new Map<string, LiveBrowserSession>()
const listeners = new Set<() => void>()

export type LivePatch = Partial<Omit<LiveBrowserSession, 'key' | 'steps' | 'thumbnails' | 'updatedAt'>> & {
  /** Neuer Schritt (wird an die Liste gehängt). */
  addStep?: { action: string; text: string }
  /** Neue Vorschau (JPEG data:-URL). */
  addThumbnail?: string
}

function notify(): void {
  for (const fn of [...listeners]) {
    try {
      fn()
    } catch {
      /* Zuhörer-Fehler stören die Werkzeuge nicht */
    }
  }
}

/** Legt die Sitzung an oder aktualisiert sie. `base` liefert die Felder für eine neue Sitzung. */
export function updateLive(key: string, base: () => Omit<LiveBrowserSession, 'key' | 'steps' | 'thumbnails' | 'updatedAt'>, patch: LivePatch): void {
  const now = new Date().toISOString()
  const prev = sessions.get(key)
  const { addStep, addThumbnail, ...fields } = patch
  const s: LiveBrowserSession = prev ? { ...prev, ...fields } : { ...base(), ...fields, key, steps: [], thumbnails: [], updatedAt: now }
  if (addStep) {
    const step: LiveStep = { action: addStep.action, text: addStep.text, at: now }
    s.steps = [...s.steps, step].slice(-MAX_STEPS)
    s.step = addStep.text
  }
  if (addThumbnail) s.thumbnails = [...s.thumbnails, addThumbnail].slice(-MAX_THUMBS)
  s.updatedAt = now
  sessions.set(key, s)
  notify()
}

export function endLive(key: string): void {
  if (sessions.delete(key)) notify()
}

export function listLive(): LiveBrowserSession[] {
  return [...sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function getLive(key: string): LiveBrowserSession | null {
  return sessions.get(key) ?? null
}

/** Ändert ein Feld ohne neuen Schritt (z. B. running nach Thread-Ende). */
export function setLiveField(key: string, fields: Partial<Pick<LiveBrowserSession, 'running' | 'threadTitle' | 'chromeWindowId' | 'chromeTabMarker' | 'chromeOwnWindow'>>): void {
  const s = sessions.get(key)
  if (!s) return
  sessions.set(key, { ...s, ...fields })
  notify()
}

export function onLiveChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Nur für Tests. */
export function clearLive(): void {
  sessions.clear()
}
