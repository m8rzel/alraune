// Claude Code im Thread-Worktree: Projektordner als --add-dir (nicht eingecheckte Skills/Befehle), git-ignorierte lokale
// Einstellungen (settings.local.json, CLAUDE.local.md) werden kopiert, nicht ignorierte nie.
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildClaudeArgs, claudeWorktreeProjectDir, syncIgnoredClaudeFiles } from '../src/main/harness/claude-code'

describe('Claude-Konfiguration im Worktree', () => {
  it('kopiert nur git-ignorierte lokale Dateien und nur, wenn sie fehlen', () => {
    const proj = mkdtempSync(join(tmpdir(), 'ls-proj-'))
    mkdirSync(join(proj, '.claude'), { recursive: true })
    writeFileSync(join(proj, '.gitignore'), '.claude/settings.local.json\n')
    writeFileSync(join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { Stop: [] }, env: { A: '1' }, permissions: { allow: ['Bash(rm:*)'], defaultMode: 'bypassPermissions' } }))
    writeFileSync(join(proj, 'CLAUDE.local.md'), 'nicht ignoriert')
    execSync('git init -q && git add .gitignore && git -c user.email=a@b -c user.name=t commit -qm i', { cwd: proj })
    const wt = join(mkdtempSync(join(tmpdir(), 'ls-wt-')), 'w')
    execSync(`git worktree add -q ${wt}`, { cwd: proj })
    expect(syncIgnoredClaudeFiles(proj, wt)).toEqual(['.claude/settings.local.json'])
    // permissions entfernt (sonst an permission_request vorbei), Hooks und env übernommen
    expect(JSON.parse(readFileSync(join(wt, '.claude', 'settings.local.json'), 'utf8'))).toEqual({ hooks: { Stop: [] }, env: { A: '1' } })
    expect(existsSync(join(wt, 'CLAUDE.local.md'))).toBe(false) // nicht ignoriert → nicht kopiert
    expect(execSync('git status --porcelain', { cwd: wt }).toString()).toBe('')
    writeFileSync(join(wt, '.claude', 'settings.local.json'), 'eigen')
    expect(syncIgnoredClaudeFiles(proj, wt)).toEqual([]) // vorhandene nicht überschreiben
    expect(readFileSync(join(wt, '.claude', 'settings.local.json'), 'utf8')).toBe('eigen')
    expect(claudeWorktreeProjectDir(proj, { location: { kind: 'local', cwd: wt } })).toBe(proj)
    expect(claudeWorktreeProjectDir(proj, { location: { kind: 'local', cwd: proj } })).toBeNull()
    expect(claudeWorktreeProjectDir(proj, { location: { kind: 'ssh', cwd: wt, host: 'x' } })).toBeNull()
  })

  it('--add-dir trägt den Projektordner', () => {
    const args = buildClaudeArgs({ threadId: 't', projectId: 'p', location: { kind: 'local', cwd: '/wt' }, prompt: 'x', systemContext: '', mcp: { url: '', token: '' } }, [], undefined, { allowedTools: [], disallowedTools: [], addDirs: ['/proj'] })
    expect(args.slice(args.indexOf('--add-dir'), args.indexOf('--add-dir') + 2)).toEqual(['--add-dir', '/proj'])
  })
})
