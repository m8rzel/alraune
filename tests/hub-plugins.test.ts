// Plugins und Marktplätze: Übernahme aus Claude Code (nur lesend), Installation aus dem Katalog, Auswahl, Weitergabe.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { claudePluginArgs } from '../src/main/harness/claude-code'
import { pluginRunsCommands } from '../src/shared/api/hub'
import {
  activePlugins,
  componentsOf,
  gitUrlOf,
  importClaudeMarketplaces,
  importClaudePlugins,
  installPlugin,
  listPlugins,
  marketplaceCatalog,
  parseMarketplaceInput,
  pluginsForPick,
  removeMarketplace,
  scanClaudeMarketplaces,
  scanClaudePlugins,
  setPluginEnabled,
  setPluginInPick,
  uninstallPlugin
} from '../src/main/hub/plugins'

let dataDir: string
let home: string
let threadId: string
const w = (p: string, s: string) => {
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, s)
}
const skill = (name: string, word: string) => `---\nname: ${name}\ndescription: Liefert ${word}\n---\n${word}\n`

beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'leitstand-plugins-'))
  initContext({ dataDir, deviceName: 'Test' })
  const projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'T', harness: 'codex', status: 'review' }).id
  home = mkdtempSync(join(tmpdir(), 'leitstand-plugins-home-'))
  const mk = join(home, '.claude', 'plugins', 'marketplaces', 'testmarkt')
  w(
    join(mk, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({
      name: 'testmarkt',
      plugins: [
        { name: 'alpha', description: 'Mit Hooks', source: './plugins/alpha' },
        { name: 'beta', description: 'Nur ein Skill', source: './', strict: false, skills: ['./skills/beta'] },
        { name: 'gamma', source: { source: 'github', repo: 'beispiel/gamma' } },
        { name: 'delta', source: { source: 'npm', package: 'x' } },
        { name: 'flucht', source: '../../..' }
      ]
    })
  )
  w(join(mk, 'plugins', 'alpha', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'alpha', version: '1.0.0', description: 'Alpha' }))
  w(join(mk, 'plugins', 'alpha', 'skills', 'eins', 'SKILL.md'), skill('eins', 'EINS-1'))
  w(join(mk, 'plugins', 'alpha', 'commands', 'los.md'), 'los')
  w(join(mk, 'plugins', 'alpha', 'hooks', 'hooks.json'), '{"hooks":{}}')
  w(join(mk, 'skills', 'beta', 'SKILL.md'), skill('beta', 'BETA-2'))
  w(join(mk, 'skills', 'andere', 'SKILL.md'), skill('andere', 'NICHT-MIT'))
  // Verknüpfung im (fremden) Repo darf nicht mitkopiert werden
  w(join(home, 'geheim', 'daten.txt'), 'x')
  symlinkSync(join(home, 'geheim'), join(mk, 'plugins', 'alpha', 'skills', 'link'))
  w(join(home, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify({ testmarkt: { source: { source: 'github', repo: 'beispiel/testmarkt' }, installLocation: mk } }))
  const inst = join(home, '.claude', 'plugins', 'cache', 'testmarkt', 'omega', '1')
  w(join(inst, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'omega', description: 'Omega' }))
  w(join(inst, 'skills', 'drei', 'SKILL.md'), skill('drei', 'DREI-3'))
  w(join(inst, '.in_use'), '')
  // strict:false aus einem Marktplatz-Stamm: nur die deklarierte Skill zählt
  const mine = join(home, '.claude', 'plugins', 'cache', 'testmarkt', 'eigen', 'abc')
  w(join(mine, 'skills', 'mein', 'SKILL.md'), skill('mein', 'MEIN-4'))
  w(join(mine, 'skills', 'fremd', 'SKILL.md'), skill('fremd', 'FREMD-5'))
  w(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({
      version: 2,
      plugins: {
        'omega@testmarkt': [{ scope: 'user', installPath: inst, version: '1' }],
        'eigen@testmarkt': [{ scope: 'user', installPath: mine, version: 'abc', entryDeclarations: { skills: ['./skills/mein'], strict: false, relativeSource: './' } }]
      }
    }))
})

describe('Plugins', () => {
  it('Quellen: selbst eingetragene auch privat (https/SSH), Plugin-Quellen nur öffentlich, nie mit Zugangsdaten', () => {
    expect(parseMarketplaceInput('anthropics/claude-plugins-official')).toEqual({ source: 'github', repo: 'anthropics/claude-plugins-official' })
    expect(parseMarketplaceInput('https://github.com/a/b.git')).toEqual({ source: 'github', repo: 'a/b' })
    // SSH-Adressen für eigene (private) Marktplätze
    expect(parseMarketplaceInput('git@github.com:firma/intern.git')).toEqual({ source: 'url', url: 'git@github.com:firma/intern.git' })
    expect(parseMarketplaceInput('ssh://git@git.example.com:2222/team/markt.git')).toEqual({ source: 'url', url: 'ssh://git@git.example.com:2222/team/markt.git' })
    expect(gitUrlOf({ source: 'url', url: 'git@github.com:firma/intern.git' }, true)).toBe('git@github.com:firma/intern.git')
    // … aber nie als Quelle eines Plugins aus einem fremden Katalog
    expect(() => gitUrlOf({ source: 'url', url: 'git@github.com:firma/intern.git' })).toThrow(/öffentliche/)
    // Zugangsdaten in der Adresse, fremde Transporte und Optionen als Host bleiben verboten
    expect(() => parseMarketplaceInput('https://nutzer:geheim@example.com/r.git')).toThrow(/ohne Zugangsdaten/)
    expect(() => gitUrlOf({ source: 'url', url: 'https://nutzer:geheim@example.com/r.git' }, true)).toThrow()
    expect(() => gitUrlOf({ source: 'url', url: 'file:///etc' }, true)).toThrow()
    expect(() => gitUrlOf({ source: 'url', url: 'ext::sh -c touch% /tmp/x' }, true)).toThrow()
    expect(() => parseMarketplaceInput('git@-oProxyCommand=touch:x')).toThrow()
    expect(() => parseMarketplaceInput('git@github.com:-u/x')).toThrow()
  })

  it('Marktplatz aus Claude übernehmen, Katalog lesen', () => {
    expect(scanClaudeMarketplaces(home)).toMatchObject([{ name: 'testmarkt', plugins: 5, exists: false, problem: null }])
    importClaudeMarketplaces(['testmarkt'], home)
    const cat = marketplaceCatalog('testmarkt')
    expect(cat.map((e) => [e.name, e.supported])).toEqual([
      ['alpha', true],
      ['beta', true],
      ['gamma', true],
      ['delta', false],
      ['flucht', false]
    ])
  })

  it('Installieren: Hooks erst nach Einschalten, strict:false nur mit seinen Teilen, kein Ausbruch', async () => {
    const a = await installPlugin('testmarkt', 'alpha')
    expect(a).toMatchObject({ id: 'alpha@testmarkt', enabled: false, components: { skills: 1, commands: 1, hooks: true } })
    const b = await installPlugin('testmarkt', 'beta')
    expect(b.enabled).toBe(true)
    const bdir = join(dataDir, 'plugins', 'testmarkt', 'beta')
    expect(existsSync(join(bdir, 'skills', 'beta', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(bdir, 'skills', 'andere'))).toBe(false)
    expect(existsSync(join(dataDir, 'plugins', 'testmarkt', 'alpha', 'skills', 'link'))).toBe(false)
    expect(JSON.parse(readFileSync(join(bdir, '.claude-plugin', 'plugin.json'), 'utf8'))).toMatchObject({ name: 'beta', skills: ['./skills/beta'] })
    await expect(installPlugin('testmarkt', 'flucht')).rejects.toThrow(/außerhalb/)
    await expect(installPlugin('testmarkt', 'delta')).rejects.toThrow(/nicht unterstützt/)
    expect(marketplaceCatalog('testmarkt').find((e) => e.name === 'beta')?.installed).toBe(true)
  })

  it('Aus Claude Code übernehmen (Quelle unberührt)', () => {
    expect(scanClaudePlugins(home)).toMatchObject([
      { id: 'omega@testmarkt', problem: null, exists: false },
      { id: 'eigen@testmarkt', problem: null }
    ])
    const r = importClaudePlugins(['omega@testmarkt', 'eigen@testmarkt'], home)
    expect(r.imported.map((p) => p.id)).toEqual(['omega@testmarkt', 'eigen@testmarkt'])
    expect(r.imported[1].components.skills).toBe(1)
    expect(existsSync(join(dataDir, 'plugins', 'testmarkt', 'eigen', 'skills', 'fremd'))).toBe(false)
    uninstallPlugin('eigen@testmarkt')
    expect(existsSync(join(dataDir, 'plugins', 'testmarkt', 'omega', '.in_use'))).toBe(false)
    expect(existsSync(join(home, '.claude', 'plugins', 'cache', 'testmarkt', 'omega', '1', '.in_use'))).toBe(true)
    expect(listPlugins().map((p) => p.id)).toEqual(['alpha@testmarkt', 'beta@testmarkt', 'omega@testmarkt'])
  })

  it('Auswahl und Weitergabe: Skills für Codex, Ordner und Abschalten für Claude', () => {
    const pick = { kind: 'thread' as const, threadId }
    expect(activePlugins(pick, 'codex').flatMap((p) => p.skills.map((s) => s.name))).toEqual(['beta:beta', 'omega:drei'])
    setPluginEnabled('alpha@testmarkt', true)
    setPluginInPick(pick, 'beta@testmarkt', false)
    const act = activePlugins(pick, 'claude-code')
    expect(act.map((p) => p.id)).toEqual(['alpha@testmarkt', 'omega@testmarkt'])
    expect(pluginsForPick({ kind: 'coordinator', projectId: 'x' })).toEqual([])
    const args = claudePluginArgs({ location: { kind: 'local', cwd: '/tmp' }, plugins: act.map((p) => ({ id: p.id, dir: p.dir })), managedPlugins: ['alpha@testmarkt', 'beta@testmarkt'] } as never)
    expect(args.slice(0, 2)).toEqual(['--settings', JSON.stringify({ enabledPlugins: { 'alpha@testmarkt': false, 'beta@testmarkt': false } })])
    expect(args.filter((a) => a === '--plugin-dir')).toHaveLength(2)
    expect(claudePluginArgs({ location: { kind: 'ssh' }, plugins: [{ id: 'x', dir: '/x' }] } as never)).toEqual([])
  })

  it('MCP- und LSP-Server zählen wie Hooks (startet Befehle)', () => {
    const d = mkdtempSync(join(tmpdir(), 'leitstand-plugin-mcp-'))
    w(join(d, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'x', lspServers: {} }))
    w(join(d, '.mcp.json'), '{"mcpServers":{}}')
    const c = componentsOf(d)
    expect([c.mcp, c.lsp, c.hooks, pluginRunsCommands(c)]).toEqual([true, true, false, true])
    const l = mkdtempSync(join(tmpdir(), 'leitstand-plugin-lsp-'))
    w(join(l, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'y' }))
    w(join(l, '.lsp.json'), '{}')
    const cl = componentsOf(l)
    expect([cl.mcp, cl.lsp, pluginRunsCommands(cl)]).toEqual([false, true, true])
  })

  it('Entfernen: wiederherstellbar, Abwahl aufgeräumt; Marktplatz entfernen lässt Plugins stehen', () => {
    uninstallPlugin('beta@testmarkt')
    expect(getRepo().getSetting<string[]>(`threads.pluginsOff.${threadId}`, [])).toEqual([])
    expect(existsSync(join(dataDir, 'plugins-entfernt'))).toBe(true)
    removeMarketplace('testmarkt')
    expect(listPlugins().map((p) => p.id)).toEqual(['alpha@testmarkt', 'omega@testmarkt'])
  })
})
