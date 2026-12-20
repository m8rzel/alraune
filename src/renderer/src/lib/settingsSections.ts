// Bereiche des Einstellungsdialogs (components/settings/SettingsDialog.tsx) und wohin ein Sprung führt.
// Ohne React, damit testbar: Reihenfolge der Navigation, Titel, Zuordnung eines Sprungziels zum Bereich.

export const SETTINGS_SECTIONS = [
  { id: 'general', label: 'Allgemein', group: 'Du' },
  { id: 'account', label: 'Konto', group: 'Du' },
  { id: 'billing', label: 'Abo', group: 'Du' },
  { id: 'org', label: 'Organisation', group: 'Du' },
  { id: 'usage', label: 'Nutzung', group: 'Du' },
  { id: 'harness', label: 'Harnesses', group: 'Agenten' },
  { id: 'routing', label: 'Routing', group: 'Agenten' },
  { id: 'permissions', label: 'Rechte', group: 'Agenten' },
  { id: 'connectors', label: 'Connectors', group: 'Erweiterungen' },
  { id: 'skills', label: 'Skills', group: 'Erweiterungen' },
  { id: 'plugins', label: 'Plugins', group: 'Erweiterungen' },
  { id: 'secrets', label: 'Geheimnisse für Live-Seiten', group: 'Erweiterungen' },
  { id: 'devices', label: 'Geräte', group: 'Diese App' },
  { id: 'sync', label: 'Speicherort & Schlüssel', group: 'Diese App' },
  { id: 'data', label: 'Daten', group: 'Diese App' },
  { id: 'shortcuts', label: 'Tastaturkürzel', group: 'Diese App' }
] as const

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id']

export function isSettingsSection(x: unknown): x is SettingsSection {
  return typeof x === 'string' && SETTINGS_SECTIONS.some((s) => s.id === x)
}

export function settingsLabel(id: SettingsSection): string {
  return SETTINGS_SECTIONS.find((s) => s.id === id)?.label ?? 'Einstellungen'
}

/**
 * Bereich nach einem Öffnen: ein ausdrückliches Ziel gewinnt (Sprung aus „Einstellungen → Abo“ usw.); ohne Ziel
 * (⌘, oder Menü „Einstellungen…“) bleibt ein offener Dialog, wo er ist, sonst „Allgemein“. Unbekannte Ziele
 * (z. B. aus einem Menü-Ereignis) führen nie ins Leere, sondern nach „Allgemein“.
 */
export function settingsAfterOpen(current: SettingsSection | null, requested?: unknown): SettingsSection {
  if (requested !== undefined && requested !== null) return isSettingsSection(requested) ? requested : 'general'
  return current ?? 'general'
}
