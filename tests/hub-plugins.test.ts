// Plugins and marketplaces: import from Claude Code (read-only), installation from the catalog, selection, passing on.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { buildClaudeArgs, claudePluginArgs } from '../src/main/harness/claude-code'
import { pluginRunsCommands } from '../src/shared/api/hub'
import {
  activePlugins,
  checkMarketName,
  componentsOf,
  diffCatalog,
  gitSubdirUrl,
  gitUrlOf,
  listMarketplaces,
  marketplaceRemovalInfo,
  updatePlugin,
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

// Archive source: a small tar.gz with a plugin folder, delivered via a stubbed fetch
let ARCHIVE_SHA = ''
let archiveBytes: Buffer
let zipBytes: Buffer
function buildArchive(): void {
  const d = mkdtempSync(join(tmpdir(), 'leitstand-archiv-'))
  w(join(d, 'archiv-1.0', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'archiv', version: '1.0' }))
  w(join(d, 'archiv-1.0', 'skills', 'a', 'SKILL.md'), skill('a', 'ARCHIV-6'))
  execFileSync('/usr/bin/tar', ['-czf', join(d, 'a.tgz'), '-C', d, 'archiv-1.0'])
  archiveBytes = readFileSync(join(d, 'a.tgz'))
  // the same as a GitHub-style zip (one folder "repo-main/")
  if (process.platform === 'darwin') execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(d, 'archiv-1.0'), join(d, 'a.zip')])
  else execFileSync('zip', ['-qr', join(d, 'a.zip'), 'archiv-1.0'], { cwd: d })
  zipBytes = readFileSync(join(d, 'a.zip'))
  ARCHIVE_SHA = createHash('sha256').update(archiveBytes).digest('hex')
}

beforeAll(() => {
  buildArchive()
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
        { name: 'delta', source: { source: 'svn', url: 'x' } },
        { name: 'flucht', source: '../../..' },
        { name: 'anders', source: './plugins/anders' },
        { name: 'befehl', source: { source: 'command', command: 'mkdir -p out/.claude-plugin out/skills/b && printf \'{"name":"befehl"}\' > out/.claude-plugin/plugin.json', path: 'out' } },
        { name: 'archiv', source: { source: 'archive', url: 'https://example.invalid/archiv.tgz', sha256: ARCHIVE_SHA } },
        { name: 'paket', source: { source: 'npm', package: '@firma/plugin', version: '1.2.3' } },
        { name: 'fest', source: { source: 'github', repo: 'beispiel/fest', sha: 'a'.repeat(40) } }
      ]
    })
  )
  w(join(mk, 'plugins', 'alpha', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'alpha', version: '1.0.0', description: 'Alpha' }))
  w(join(mk, 'plugins', 'alpha', 'skills', 'eins', 'SKILL.md'), skill('eins', 'EINS-1'))
  w(join(mk, 'plugins', 'alpha', 'commands', 'los.md'), 'los')
  w(join(mk, 'plugins', 'alpha', 'hooks', 'hooks.json'), '{"hooks":{}}')
  w(join(mk, 'skills', 'beta', 'SKILL.md'), skill('beta', 'BETA-2'))
  w(join(mk, 'plugins', 'anders', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'ganz-anders' }))
  w(join(mk, 'skills', 'andere', 'SKILL.md'), skill('andere', 'NICHT-MIT'))
  // A link in the (foreign) repo must not be copied along
  w(join(home, 'geheim', 'daten.txt'), 'x')
  symlinkSync(join(home, 'geheim'), join(mk, 'plugins', 'alpha', 'skills', 'link'))
  w(join(home, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify({ testmarkt: { source: { source: 'github', repo: 'beispiel/testmarkt' }, installLocation: mk } }))
  const inst = join(home, '.claude', 'plugins', 'cache', 'testmarkt', 'omega', '1')
  w(join(inst, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'omega', description: 'Omega' }))
  w(join(inst, 'skills', 'drei', 'SKILL.md'), skill('drei', 'DREI-3'))
  w(join(inst, '.in_use'), '')
  // strict:false from a marketplace root: only the declared skill counts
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
  it('sources: self-added ones also private (https/SSH), plugin sources only public, never with credentials', () => {
    expect(parseMarketplaceInput('anthropics/claude-plugins-official')).toEqual({ source: 'github', repo: 'anthropics/claude-plugins-official' })
    expect(parseMarketplaceInput('https://github.com/a/b.git')).toEqual({ source: 'github', repo: 'a/b' })
    // SSH addresses for own (private) marketplaces
    expect(parseMarketplaceInput('git@github.com:firma/intern.git')).toEqual({ source: 'url', url: 'git@github.com:firma/intern.git' })
    expect(parseMarketplaceInput('ssh://git@git.example.com:2222/team/markt.git')).toEqual({ source: 'url', url: 'ssh://git@git.example.com:2222/team/markt.git' })
    expect(gitUrlOf({ source: 'url', url: 'git@github.com:firma/intern.git' }, true)).toBe('git@github.com:firma/intern.git')
    // … but never as the source of a plugin from a foreign catalog
    expect(() => gitUrlOf({ source: 'url', url: 'git@github.com:firma/intern.git' })).toThrow(/öffentliche/)
    // Credentials in the address, foreign transports and options as host stay forbidden
    expect(() => parseMarketplaceInput('https://nutzer:geheim@example.com/r.git')).toThrow(/ohne Zugangsdaten/)
    expect(() => gitUrlOf({ source: 'url', url: 'https://nutzer:geheim@example.com/r.git' }, true)).toThrow()
    expect(() => gitUrlOf({ source: 'url', url: 'file:///etc' }, true)).toThrow()
    expect(() => gitUrlOf({ source: 'url', url: 'ext::sh -c touch% /tmp/x' }, true)).toThrow()
    expect(() => parseMarketplaceInput('git@-oProxyCommand=touch:x')).toThrow()
    expect(() => parseMarketplaceInput('git@github.com:-u/x')).toThrow()
  })

  it('import marketplace from Claude, read catalog', () => {
    expect(scanClaudeMarketplaces(home)).toMatchObject([{ name: 'testmarkt', plugins: 10, exists: false, problem: null }])
    importClaudeMarketplaces(['testmarkt'], home)
    const cat = marketplaceCatalog('testmarkt')
    expect(cat.map((e) => [e.name, e.supported])).toEqual([
      ['alpha', true],
      ['beta', true],
      ['gamma', true],
      ['delta', false],
      ['flucht', false],
      ['anders', true],
      ['befehl', true],
      ['archiv', true],
      ['paket', true],
      ['fest', true]
    ])
    const by = (n: string) => cat.find((e) => e.name === n)!
    expect([by('befehl').command, by('befehl').sourceKind]).toEqual([expect.stringContaining('mkdir -p out'), 'Command'])
    expect([by('archiv').pin, by('paket').pin, by('fest').pin, by('alpha').pin]).toEqual([`SHA-256 ${ARCHIVE_SHA.slice(0, 12)}`, 'Version 1.2.3', 'Commit aaaaaaa', null])
    expect(cat.find((e) => e.name === 'anders')?.nameWarning).toMatch(/„ganz-anders“/)
    expect(cat.find((e) => e.name === 'alpha')?.nameWarning).toBeNull()
  })

  it('naming rules: reserved names only from anthropics, no duplicates (not even spelled differently)', () => {
    const fremd = { source: 'github', repo: 'jemand/markt' } as const
    expect(() => checkMarketName('claude-plugins-official', fremd)).toThrow(/vorbehalten/)
    expect(() => checkMarketName('anthropic-tools-v2', fremd)).toThrow(/vorbehalten/)
    expect(() => checkMarketName('official-claude-plugins', { source: 'url', url: 'https://example.com/m.git' })).toThrow(/vorbehalten/)
    expect(() => checkMarketName('claude-plugins-official', { source: 'github', repo: 'anthropics/claude-plugins-official' })).not.toThrow()
    expect(() => checkMarketName('claude-plugins-official', { source: 'url', url: 'https://github.com/anthropics/claude-plugins-official.git' })).not.toThrow()
    expect(() => checkMarketName('claude-plugins-official', { source: 'url', url: 'git@github.com:anthropics/claude-plugins-official.git' })).not.toThrow()
    expect(() => checkMarketName('claude-plugins-official', { source: 'url', url: 'git@github.com:anthropics-fake/x.git' })).toThrow(/vorbehalten/)
    expect(() => checkMarketName('mein-claude-markt', fremd)).not.toThrow()
    // already added – also in a different spelling; allowed when updating the same marketplace
    expect(() => checkMarketName('testmarkt', fremd)).toThrow(/schon eingetragen/)
    expect(() => checkMarketName('TestMarkt', fremd)).toThrow(/schon eingetragen/)
    expect(() => checkMarketName('testmarkt', fremd, 'testmarkt')).not.toThrow()
  })

  it('install: hooks only after enabling, strict:false only with its parts, no escape', async () => {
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
    // Command only after confirming exactly this command
    await expect(installPlugin('testmarkt', 'befehl')).rejects.toThrow(/bestätigen/)
    await expect(installPlugin('testmarkt', 'befehl', 'rm -rf /')).rejects.toThrow(/bestätigen/)
    const cmd = marketplaceCatalog('testmarkt').find((e) => e.name === 'befehl')!.command!
    expect((await installPlugin('testmarkt', 'befehl', cmd)).id).toBe('befehl@testmarkt')
    uninstallPlugin('befehl@testmarkt')
    // Archive: checksum must match, a single folder in the archive is the plugin
    const fake = (bytes: Buffer) =>
      vi.fn(async () => ({ ok: true, status: 200, url: 'https://example.invalid/archiv.tgz', headers: new Headers(), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }))
    vi.stubGlobal('fetch', fake(Buffer.concat([archiveBytes, Buffer.from('x')])))
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    await expect(installPlugin('testmarkt', 'archiv')).rejects.toThrow(/Prüfsumme/)
    vi.stubGlobal('fetch', fake(archiveBytes))
    const ar = await installPlugin('testmarkt', 'archiv')
    expect([ar.components.skills, existsSync(join(dataDir, 'plugins', 'testmarkt', 'archiv', 'skills', 'a', 'SKILL.md'))]).toEqual([1, true])
    uninstallPlugin('archiv@testmarkt')
    // Zip (without a checksum in the entry it does not work: one is given here – so an own entry without)
    const mj = join(dataDir, 'marketplaces', 'testmarkt', '.claude-plugin', 'marketplace.json')
    const m = JSON.parse(readFileSync(mj, 'utf8'))
    m.plugins.push({ name: 'zipper', source: { source: 'archive', url: 'https://example.invalid/main.zip' } }, { name: 'kurz', source: { source: 'git-subdir', url: 'o/r', path: 'p' } })
    writeFileSync(mj, JSON.stringify(m))
    vi.stubGlobal('fetch', fake(zipBytes))
    const z = await installPlugin('testmarkt', 'zipper')
    expect(z.components.skills).toBe(1)
    vi.unstubAllGlobals()
    uninstallPlugin('zipper@testmarkt')
    expect(marketplaceCatalog('testmarkt').find((e) => e.name === 'kurz')).toMatchObject({ sourceKind: 'Git', supported: true })
    expect([gitSubdirUrl('o/r'), gitSubdirUrl('https://x.example/r.git')]).toEqual(['https://github.com/o/r.git', 'https://x.example/r.git'])
    // Redirect to http is rejected
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 302, url: '', headers: new Headers({ location: 'http://example.invalid/a.zip' }), body: null })))
    await expect(installPlugin('testmarkt', 'zipper')).rejects.toThrow(/unsichere Adresse/)
    vi.unstubAllGlobals()
    m.plugins = m.plugins.filter((e: { name: string }) => e.name !== 'zipper' && e.name !== 'kurz')
    writeFileSync(mj, JSON.stringify(m))
    expect(marketplaceCatalog('testmarkt').find((e) => e.name === 'beta')?.installed).toBe(true)
    expect(b.warning).toBeUndefined()
    expect((await installPlugin('testmarkt', 'anders')).warning).toMatch(/„ganz-anders“.*„anders“/)
    uninstallPlugin('anders@testmarkt')
  })

  it('import from Claude Code (source untouched)', () => {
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

  it('selection and passing on: skills for Codex, folder and disabling for Claude', () => {
    const pick = { kind: 'thread' as const, threadId }
    expect(activePlugins(pick, 'codex').flatMap((p) => p.skills.map((s) => s.name))).toEqual(['beta:beta', 'omega:drei'])
    setPluginEnabled('alpha@testmarkt', true)
    setPluginInPick(pick, 'beta@testmarkt', false)
    const act = activePlugins(pick, 'claude-code')
    expect(act.map((p) => p.id)).toEqual(['alpha@testmarkt', 'omega@testmarkt'])
    expect(pluginsForPick({ kind: 'coordinator', projectId: 'x' })).toEqual([])
    const args = claudePluginArgs({ location: { kind: 'local', cwd: '/tmp' }, plugins: act.map((p) => ({ id: p.id, dir: p.dir })), managedPlugins: ['alpha@testmarkt', 'beta@testmarkt'] } as never)
    // Disabling is in the one --settings of the run
    const all = buildClaudeArgs({ threadId: 't', projectId: 'p', location: { kind: 'local', cwd: '/tmp' }, prompt: '', systemContext: '', managedPlugins: ['alpha@testmarkt', 'beta@testmarkt'] } as never)
    expect(JSON.parse(all[all.indexOf('--settings') + 1]).enabledPlugins).toEqual({ 'alpha@testmarkt': false, 'beta@testmarkt': false })
    expect(args.filter((a) => a === '--plugin-dir')).toHaveLength(2)
    expect(claudePluginArgs({ location: { kind: 'ssh' }, plugins: [{ id: 'x', dir: '/x' }] } as never)).toEqual([])
  })

  it('MCP and LSP servers count like hooks (starts commands)', () => {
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

  it('update: catalog diff, plugin anew on click, new commands switch it off', async () => {
    expect(
      diffCatalog(
        [{ name: 'a', version: '1' }, { name: 'b', version: '1' }, { name: 'c', source: './c' }],
        [{ name: 'a', version: '2' }, { name: 'c', source: './c' }, { name: 'd' }]
      )
    ).toEqual({ added: ['d'], removed: ['b'], changed: [{ name: 'a', from: '1', to: '2' }] })
    // The catalog names a new version for beta that now brings an MCP server
    const mk = join(dataDir, 'marketplaces', 'testmarkt')
    const mj = join(mk, '.claude-plugin', 'marketplace.json')
    const cat = JSON.parse(readFileSync(mj, 'utf8'))
    cat.plugins = cat.plugins.map((e: { name: string }) => (e.name === 'beta' ? { ...e, version: '2.0.0', mcpServers: './skills/beta/mcp.json' } : e))
    writeFileSync(mj, JSON.stringify(cat))
    w(join(mk, 'skills', 'beta', 'mcp.json'), '{"mcpServers":{}}')
    expect(marketplaceCatalog('testmarkt').find((e) => e.name === 'beta')?.updateAvailable).toEqual({ from: null, to: '2.0.0' })
    expect(listPlugins().find((p) => p.id === 'beta@testmarkt')?.enabled).toBe(true)
    const b2 = await updatePlugin('beta@testmarkt')
    expect([b2.version, b2.enabled, b2.components.mcp]).toEqual(['2.0.0', false, true])
    expect(marketplaceCatalog('testmarkt').find((e) => e.name === 'beta')?.updateAvailable).toBeNull()
    // own manifest with a different version: no permanent "Update", only a change in the catalog counts
    expect(marketplaceCatalog('testmarkt').find((e) => e.name === 'alpha')?.updateAvailable).toBeNull()
    const cat2 = JSON.parse(readFileSync(mj, 'utf8'))
    cat2.plugins = cat2.plugins.map((e: { name: string }) => (e.name === 'alpha' ? { ...e, version: '1.1.0' } : e))
    writeFileSync(mj, JSON.stringify(cat2))
    expect(marketplaceCatalog('testmarkt').find((e) => e.name === 'alpha')?.updateAvailable).toEqual({ from: '1.0.0', to: '1.1.0' })
    const a2 = await updatePlugin('alpha@testmarkt')
    expect([a2.version, a2.enabled]).toEqual(['1.1.0', true]) // enabled, same command kinds: stays on (the UI asks beforehand)
    expect(marketplaceCatalog('testmarkt').find((e) => e.name === 'alpha')?.updateAvailable).toBeNull()
    // Removing shows beforehand what disappears
    expect(marketplaceRemovalInfo('testmarkt')).toEqual({ entries: 10, installed: ['alpha', 'beta', 'omega'] })
  })

  it('from Claude Code with an SSH address: imported as a git source and updatable', () => {
    const h = mkdtempSync(join(tmpdir(), 'leitstand-plugins-ssh-'))
    const loc = join(h, '.claude', 'plugins', 'marketplaces', 'intern')
    w(join(loc, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'intern', plugins: [] }))
    w(
      join(h, '.claude', 'plugins', 'known_marketplaces.json'),
      JSON.stringify({ intern: { source: { source: 'git', url: 'git@github.com:firma/intern.git' }, installLocation: loc } })
    )
    importClaudeMarketplaces(['intern'], h)
    const m = listMarketplaces().find((x) => x.name === 'intern')
    expect(m).toMatchObject({ source: 'git@github.com:firma/intern.git', canUpdate: true, autoCheck: false })
    removeMarketplace('intern')
  })

  it('remove: restorable, deselection cleaned up; removing a marketplace leaves plugins in place', () => {
    uninstallPlugin('beta@testmarkt')
    expect(getRepo().getSetting<string[]>(`threads.pluginsOff.${threadId}`, [])).toEqual([])
    expect(existsSync(join(dataDir, 'plugins-entfernt'))).toBe(true)
    removeMarketplace('testmarkt')
    expect(listPlugins().map((p) => p.id)).toEqual(['alpha@testmarkt', 'omega@testmarkt'])
  })
})
