// Projekteinstellungen: alle früheren Einstellungen bleiben erreichbar, Mitteilungen lassen sich je Projekt abschalten.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { getNotifyPrefs, setNotifyPrefs } from '../src/main/projects/notify-prefs'

const SRC = join(__dirname, '..', 'src', 'renderer', 'src')
const dialog = readFileSync(join(SRC, 'components', 'project', 'ProjectSettingsDialog.tsx'), 'utf8')

describe('Projekteinstellungen', () => {
  it('Navigation wie in Claude: drei Gruppen, acht Bereiche', () => {
    for (const label of ['Allgemein', 'Benachrichtigungen', 'Gedächtnis', 'Routing', 'Umgebung', 'Werkzeuge', 'Nutzung', 'Erweitert']) expect(dialog).toContain(`label: '${label}'`)
    expect(dialog).toMatch(/width=\{810\} height=\{675\}/)
  })

  it('jede frühere Einstellung ist im Dialog erreichbar', () => {
    const reachable = {
      'Name': "act('projects.update', p.id, { name",
      'Anweisungen': 'instructions',
      'Symbol und Farbe': '<SymbolColorPicker',
      'Koordinator (Harness, Modell, Aufwand)': "act('coordinator.set'",
      'Arbeitsordner': "invoke('ui.openFolder'",
      'Arbeitsort': '<LocationDialog',
      'GitHub': '<ProjectGithub',
      'Connectors': '<ProjectConnectors',
      'Rechte': '<PermissionsSection',
      'Angeheftete Dateien': '<PinnedFilesSection',
      'Gedächtnis-Dokumente': '<MemoryEditor',
      'Kosten': '<CostGrid',
      'Speicher und Worktrees': '<StorageSection',
      'Routing-Regeln': '<RuleDialog',
      'Mitteilungen': "'projects.notify.set'",
      'Übergabe': "kind: 'handoff'",
      'Archivieren': 'setArchived(',
      'Löschen': "kind: 'deleteProject'"
    }
    for (const [name, anchor] of Object.entries(reachable)) expect(dialog, name).toContain(anchor)
  })

  it('der Kontext-Tab verweist auf die Einstellungen statt sie zu doppeln', () => {
    const ctx = readFileSync(join(SRC, 'views', 'project', 'ContextTab.tsx'), 'utf8')
    expect(ctx).toContain("kind: 'projectSettings'")
    for (const moved of ['<PermissionsSection', '<CostGrid', '<StorageSection', '<LocationSettings']) expect(ctx).not.toContain(moved)
  })
})

describe('Mitteilungen je Projekt', () => {
  let projectId = ''
  beforeAll(() => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-notify-')), deviceName: 'Test' })
    projectId = getRepo().createProject({ name: 'App', path: mkdtempSync(join(tmpdir(), 'leitstand-notify-p-')) }).id
  })

  it('ohne Eintrag ist alles an; Abweichungen werden gespeichert, „alles an“ räumt den Eintrag weg', () => {
    expect(getNotifyPrefs(projectId)).toEqual({ decisions: true, finished: true, failed: true, reminders: true, coordinatorAuto: true })
    expect(setNotifyPrefs(projectId, { finished: false })).toEqual({ decisions: true, finished: false, failed: true, reminders: true, coordinatorAuto: true })
    expect(getNotifyPrefs(projectId).finished).toBe(false)
    expect(getRepo().getSetting<Record<string, unknown>>('notify.projects', {})[projectId]).toBeTruthy()
    setNotifyPrefs(projectId, { finished: true, failed: 'nein' as unknown as boolean })
    expect(getNotifyPrefs(projectId).failed).toBe(true)
    expect(getRepo().getSetting<Record<string, unknown>>('notify.projects', {})[projectId]).toBeUndefined()
    expect(() => setNotifyPrefs('prj_gibtsnicht', { failed: false })).toThrow(/nicht gefunden/)
  })
})
