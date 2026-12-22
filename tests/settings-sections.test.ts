// Settings dialog: sections, titles and where a jump (⌘,, menu, "Settings → Subscription" …) leads.
import { describe, expect, it } from 'vitest'
import { isSettingsSection, SETTINGS_SECTIONS, settingsAfterOpen, settingsLabel } from '../src/renderer/src/lib/settingsSections'

describe('settings sections', () => {
  it('all sections, in this order, unique', () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual([
      'general', 'account', 'billing', 'org', 'usage',
      'harness', 'routing', 'permissions',
      'connectors', 'skills', 'plugins', 'secrets',
      'devices', 'sync', 'data', 'shortcuts'
    ])
    expect(new Set(SETTINGS_SECTIONS.map((s) => s.label)).size).toBe(SETTINGS_SECTIONS.length)
  })

  it('groups stay together, no group appears twice', () => {
    const groups = SETTINGS_SECTIONS.map((s) => s.group).filter((g, i, a) => i === 0 || a[i - 1] !== g)
    expect(groups).toEqual(['Du', 'Agenten', 'Erweiterungen', 'Diese App'])
  })

  it('former sidebar pages are settings sections', () => {
    expect(settingsLabel('harness')).toBe('Harnesses')
    expect(settingsLabel('routing')).toBe('Routing')
    expect(settingsLabel('devices')).toBe('Geräte')
    expect(settingsLabel('connectors')).toBe('Connectors')
    expect(settingsLabel('skills')).toBe('Skills')
    expect(settingsLabel('plugins')).toBe('Plugins')
  })

  it('titles match the references in messages ("Settings → …")', () => {
    expect(settingsLabel('billing')).toBe('Abo')
    expect(settingsLabel('sync')).toBe('Speicherort & Schlüssel')
    expect(settingsLabel('org')).toBe('Organisation')
    expect(settingsLabel('permissions')).toBe('Rechte')
  })

  it('only known sections count', () => {
    expect(isSettingsSection('usage')).toBe(true)
    expect(isSettingsSection('harness')).toBe(true)
    expect(isSettingsSection('library')).toBe(false)
    expect(isSettingsSection(undefined)).toBe(false)
    expect(isSettingsSection(3)).toBe(false)
  })
})

describe('jump into the settings', () => {
  it('closed without target (⌘,, menu): General', () => {
    expect(settingsAfterOpen(null)).toBe('general')
  })

  it('open without target: stays in the current section (⌘, and menu both fire)', () => {
    expect(settingsAfterOpen('org')).toBe('org')
    expect(settingsAfterOpen(settingsAfterOpen('sync'))).toBe('sync')
  })

  it('a target always wins, even over an open section', () => {
    expect(settingsAfterOpen(null, 'billing')).toBe('billing')
    expect(settingsAfterOpen('general', 'sync')).toBe('sync')
    expect(settingsAfterOpen('usage', 'permissions')).toBe('permissions')
  })

  it('unknown target leads to General instead of nowhere', () => {
    expect(settingsAfterOpen('org', 'library')).toBe('general')
    expect(settingsAfterOpen(null, '')).toBe('general')
  })
})
