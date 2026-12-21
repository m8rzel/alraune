// Bereiche des Einstellungsdialogs (components/settings/SettingsDialog.tsx) und wohin ein Sprung führt.
// Ohne React, damit testbar: Reihenfolge der Navigation, Titel, Zuordnung eines Sprungziels zum Bereich.
import { t } from '@shared/i18n'

// English source; label and group are translated on every read (getters), never at import time.
const SECTION_TABLE = [
  { id: 'general', label: 'General', group: 'You' },
  { id: 'account', label: 'Account', group: 'You' },
  { id: 'billing', label: 'Plan', group: 'You' },
  { id: 'org', label: 'Organization', group: 'You' },
  { id: 'usage', label: 'Usage', group: 'You' },
  { id: 'harness', label: 'Harnesses', group: 'Agents' },
  { id: 'routing', label: 'Routing', group: 'Agents' },
  { id: 'permissions', label: 'Permissions', group: 'Agents' },
  { id: 'connectors', label: 'Connectors', group: 'Extensions' },
  { id: 'skills', label: 'Skills', group: 'Extensions' },
  { id: 'plugins', label: 'Plugins', group: 'Extensions' },
  { id: 'secrets', label: 'Live pages', group: 'Extensions' },
  { id: 'devices', label: 'Devices', group: 'This app' },
  { id: 'sync', label: 'Storage & key', group: 'This app' },
  { id: 'data', label: 'Data', group: 'This app' },
  { id: 'shortcuts', label: 'Keyboard shortcuts', group: 'This app' }
] as const

export const SETTINGS_SECTIONS = SECTION_TABLE.map((s) => ({
  id: s.id,
  get label(): string {
    return t(s.label)
  },
  get group(): string {
    return t(s.group)
  }
}))

export type SettingsSection = (typeof SECTION_TABLE)[number]['id']

export function isSettingsSection(x: unknown): x is SettingsSection {
  return typeof x === 'string' && SETTINGS_SECTIONS.some((s) => s.id === x)
}

export function settingsLabel(id: SettingsSection): string {
  return SETTINGS_SECTIONS.find((s) => s.id === id)?.label ?? t('Settings')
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
