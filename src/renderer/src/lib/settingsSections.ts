// Bereiche des Einstellungsdialogs (components/settings/SettingsDialog.tsx) und wohin ein Sprung führt.
// Ohne React, damit testbar: Reihenfolge der Navigation, Titel, Zuordnung eines Sprungziels zum Bereich.

export const SETTINGS_SECTIONS = [
  { id: 'general', label: 'Allgemein' },
  { id: 'permissions', label: 'Rechte' },
  { id: 'account', label: 'Konto' },
  { id: 'sync', label: 'Speicherort & Schlüssel' },
  { id: 'billing', label: 'Abo' },
  { id: 'org', label: 'Organisation' },
  { id: 'usage', label: 'Nutzung' },
  { id: 'shortcuts', label: 'Tastaturkürzel' },
  { id: 'data', label: 'Daten' }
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
