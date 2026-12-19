// Werkzeug-Rechte je Connector (fragen / immer erlauben / ablehnen): Auswertung und Abbildung auf Claude Code, Codex,
// Gemini CLI und OpenCode (erzeugte Argumente/Konfiguration; Gemini und OpenCode sind hier nicht angemeldet).
import { describe, expect, it } from 'vitest'
import type { McpServerSpec } from '../src/shared/api/hub'
import type { ProjectPermissions } from '../src/shared/api/phase2'
import { connectorPolicy, splitMcpToolName, toolOverrides, withConnectorPolicy } from '../src/shared/connector-policy'
import { buildClaudeArgs } from '../src/main/harness/claude-code'
import { buildCodexArgs, codexExtraMcp } from '../src/main/harness/codex'
import { buildGeminiArgs, geminiSettings } from '../src/main/harness/gemini'
import { opencodeConfig, opencodePermissionToTool } from '../src/main/harness/opencode'
import type { HarnessRunInput } from '../src/main/harness/types'
import { claudePermissionArgs, enforcementFor, opencodePermissionConfig, opencodeToolToMcp } from '../src/main/permissions/harness-args'
import { defaultPermissions, evaluatePermission } from '../src/main/permissions/rules'

const ctx = { roots: ['/w'], cwd: '/w' }
const perms = (p: Partial<ProjectPermissions>): ProjectPermissions => ({ ...defaultPermissions('p'), ...p })

const extra: McpServerSpec[] = [
  { name: 'gh', transport: 'http', url: 'https://mcp.example/gh', headers: { Authorization: 'Bearer GEHEIM1' } },
  { name: 'files', transport: 'stdio', command: 'npx', args: ['files-mcp'] },
  { name: 'echo_x', transport: 'stdio', command: 'node', args: ['e.mjs'] }
]
const base: HarnessRunInput = { threadId: 't', projectId: 'p', location: { kind: 'local', cwd: '/w' }, prompt: 'x', systemContext: '', mcp: { url: 'http://127.0.0.1:1/mcp', token: 'tok' }, extraMcp: extra }
// gh: ganzer Connector erlaubt, aber delete_repo abgelehnt; files: abgelehnt, nur read erlaubt; echo_x: fragen, write abgelehnt
const P = perms({
  allowTools: ['mcp__gh', 'mcp__files__read'],
  denyTools: ['mcp__gh__delete_repo', 'mcp__files', 'mcp__echo_x__write']
})

describe('Connector-Rechte: Auswertung', () => {
  it('Regeln: Werkzeug vor Connector, Standard fragen', () => {
    expect(splitMcpToolName('mcp__echo-http__leitstand_echo')).toEqual({ server: 'echo-http', tool: 'leitstand_echo' })
    expect(splitMcpToolName('mcp__gh')).toEqual({ server: 'gh', tool: null })
    expect(connectorPolicy(P, 'gh', 'list').policy).toBe('allow')
    expect(connectorPolicy(P, 'gh', 'delete_repo')).toEqual({ policy: 'deny', source: 'tool' })
    expect(connectorPolicy(P, 'files', 'read')).toEqual({ policy: 'allow', source: 'tool' })
    expect(connectorPolicy(P, 'files', 'write')).toEqual({ policy: 'deny', source: 'server' })
    expect(connectorPolicy(P, 'other', 'x')).toEqual({ policy: 'ask', source: 'default' })
    expect(toolOverrides(P, 'files')).toEqual({ read: 'allow' })
    const next = withConnectorPolicy(P, 'files', null, 'allow')
    expect(next.allowTools).toContain('mcp__files')
    expect(next.denyTools).not.toContain('mcp__files')
    expect(withConnectorPolicy(P, 'gh', 'delete_repo', null).denyTools).not.toContain('mcp__gh__delete_repo')
  })

  it('evaluatePermission: ablehnen ohne Karte, erlauben ohne Karte, fragen mit „immer erlauben“', () => {
    expect(evaluatePermission(P, ctx, 'mcp__gh__list', {}).verdict).toBe('allow')
    expect(evaluatePermission(P, ctx, 'mcp__gh__delete_repo', {})).toMatchObject({ verdict: 'deny', canRemember: false })
    expect(evaluatePermission(P, ctx, 'mcp__files__write', {}).verdict).toBe('deny')
    expect(evaluatePermission(P, ctx, 'mcp__files__read', {}).verdict).toBe('allow')
    const ask = evaluatePermission(P, ctx, 'mcp__echo_x__echo', {})
    expect(ask).toMatchObject({ verdict: 'ask', canRemember: true, remember: { kind: 'tool', value: 'mcp__echo_x__echo' } })
    expect(evaluatePermission(perms({ denyTools: ['WebFetch'] }), ctx, 'WebFetch', {}).verdict).toBe('deny')
  })
})

describe('Connector-Rechte: Abbildung je CLI', () => {
  it('Claude Code: erlauben → --allowedTools, ablehnen → --disallowedTools (Connector-Sperre nur ohne Einzel-Freigabe)', () => {
    const a = claudePermissionArgs(P)
    expect(a.allowedTools).toEqual(expect.arrayContaining(['mcp__gh', 'mcp__files__read']))
    expect(a.disallowedTools).toEqual(expect.arrayContaining(['mcp__gh__delete_repo', 'mcp__echo_x__write']))
    expect(a.disallowedTools).not.toContain('mcp__files') // sonst wäre files__read gesperrt (Sperre geht bei Claude vor)
    expect(claudePermissionArgs(perms({ denyTools: ['mcp__files'] })).disallowedTools).toContain('mcp__files')
    const args = buildClaudeArgs(base, [], '/tmp/c.json', a)
    expect(args[args.indexOf('--disallowedTools') + 1]).toContain('mcp__gh__delete_repo')
    expect(args[args.indexOf('--allowedTools') + 1].split(',')).toEqual(expect.arrayContaining(['mcp__gh', 'mcp__files__read']))
    // „fragen“: nicht vorab erlaubt → geht über permission_request
    expect(args[args.indexOf('--allowedTools') + 1]).not.toContain('echo_x')
    expect(args).toContain('--permission-prompt-tool')
  })

  it('Codex: approve/auto/disabled_tools, abgelehnter Connector nicht eingebunden, Leitstand-Server approve', () => {
    const { args } = codexExtraMcp(extra, P)
    const j = args.join(' ')
    expect(j).toContain('mcp_servers.gh.default_tools_approval_mode="approve"')
    expect(j).toContain('mcp_servers.gh.disabled_tools=["delete_repo"]')
    // files abgelehnt, nur read erlaubt → nur read freigeschaltet
    expect(j).toContain('mcp_servers.files.enabled_tools=["read"]')
    expect(j).toContain('mcp_servers.files.default_tools_approval_mode="approve"')
    expect(j).toContain('mcp_servers.echo_x.default_tools_approval_mode="auto"')
    expect(j).toContain('mcp_servers.echo_x.disabled_tools=["write"]')
    expect(codexExtraMcp(extra, perms({ denyTools: ['mcp__files'] })).args.join(' ')).not.toContain('mcp_servers.files.')
    expect(codexExtraMcp(extra, perms({ allowTools: ['mcp__echo_x__echo'] })).args).toContain('mcp_servers.echo_x.tools={"echo"={approval_mode="approve"}}')
    // ohne Projekt-Rechte (Tests): „fragen“ = auto
    expect(codexExtraMcp(extra).args).toContain('mcp_servers.gh.default_tools_approval_mode="auto"')
    expect(buildCodexArgs(base, P)).toContain('mcp_servers.leitstand.default_tools_approval_mode="approve"')
    expect(buildCodexArgs(base, P).join(' ')).not.toContain('GEHEIM')
  })

  it('Gemini: trust / excludeTools / includeTools, abgelehnter Connector fehlt und steht in mcp.excluded', () => {
    const s = geminiSettings(base, P).mcpServers as Record<string, any>
    expect(s.gh).toMatchObject({ httpUrl: 'https://mcp.example/gh', trust: true, excludeTools: ['delete_repo'] })
    expect(s.files).toMatchObject({ command: 'npx', trust: true, includeTools: ['read'] })
    expect(s.echo_x).toMatchObject({ command: 'node', excludeTools: ['write'] })
    expect(s.echo_x.trust).toBeUndefined()
    // keine Erlaubnisliste mehr (sie blendete die eigenen MCP-Server des Nutzers aus); Sperre über mcp.excluded
    expect(buildGeminiArgs(base, perms({ denyTools: ['mcp__files'] }))).not.toContain('--allowed-mcp-server-names')
    expect(geminiSettings(base, perms({ denyTools: ['mcp__files'] })).mcpServers).not.toHaveProperty('files')
    expect(geminiSettings(base, perms({ denyTools: ['mcp__files'] })).mcp).toEqual({ excluded: ['files'] })
  })

  it('OpenCode: permission-Einträge <server>_* und <server>_<werkzeug>, Rückfrage → mcp__-Name', () => {
    const cfg = opencodePermissionConfig(P, ['gh', 'files', 'echo_x']) as Record<string, string>
    expect(cfg['gh_*']).toBe('allow')
    expect(cfg['gh_delete_repo']).toBe('deny')
    expect(cfg['files_*']).toBe('deny')
    expect(cfg['files_read']).toBe('allow')
    expect(cfg['echo_x_*']).toBe('ask')
    expect(cfg['echo_x_write']).toBe('deny')
    // Werkzeug-Einträge stehen nach dem Connector-Eintrag (OpenCode: der letzte passende gewinnt)
    const keys = Object.keys(cfg)
    expect(keys.indexOf('files_read')).toBeGreaterThan(keys.indexOf('files_*'))
    expect(cfg.bash).toBeDefined()
    const oc = opencodeConfig(base, { permission: cfg }) as Record<string, any>
    expect(oc.permission['gh_*']).toBe('allow')
    expect(oc.mcp.gh.type).toBe('remote')
    // längster Connector-Name gewinnt (echo und echo_x)
    expect(opencodeToolToMcp('echo_x_write', ['echo', 'echo_x'])).toBe('mcp__echo_x__write')
    expect(opencodeToolToMcp('echo_write', ['echo', 'echo_x'])).toBe('mcp__echo__write')
    expect(opencodeToolToMcp('bash', ['echo'])).toBeNull()
    expect(opencodePermissionToTool({ permission: 'echo-http_leitstand_echo', patterns: ['*'] }, ['echo-http']).toolName).toBe('mcp__echo-http__leitstand_echo')
  })

  it('enforcementFor nennt die Connector-Rechte ehrlich', () => {
    expect(enforcementFor('claude-code', P).enforced.join()).toMatch(/Connector/)
    expect(enforcementFor('opencode', P).enforced.join()).toMatch(/Connector/)
    expect(enforcementFor('codex', P).notEnforced.join()).toMatch(/Connector-Werkzeuge mit „fragen“/)
    expect(enforcementFor('gemini', P).notEnforced.join()).toMatch(/Connector-Werkzeuge mit „fragen“/)
  })
})
