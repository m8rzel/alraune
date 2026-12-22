// Claude Code in the thread worktree: project folder as --add-dir (uncommitted skills/commands), git-ignored local
// settings (settings.local.json, CLAUDE.local.md) are copied, non-ignored ones never.
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildClaudeArgs, claudeWorktreeProjectDir, syncIgnoredClaudeFiles } from '../src/main/harness/claude-code'

describe('Claude configuration in the worktree', () => {
  it('copies only git-ignored local files and only when they are missing', () => {
    const proj = mkdtempSync(join(tmpdir(), 'ls-proj-'))
    mkdirSync(join(proj, '.claude'), { recursive: true })
    writeFileSync(join(proj, '.gitignore'), '.claude/settings.local.json\n')
    writeFileSync(join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { Stop: [] }, env: { A: '1' }, permissions: { allow: ['Bash(rm:*)'], defaultMode: 'bypassPermissions' } }))
    writeFileSync(join(proj, 'CLAUDE.local.md'), 'nicht ignoriert')
    execSync('git init -q && git add .gitignore && git -c user.email=a@b -c user.name=t commit -qm i', { cwd: proj })
    const wt = join(mkdtempSync(join(tmpdir(), 'ls-wt-')), 'w')
    execSync(`git worktree add -q ${wt}`, { cwd: proj })
    expect(syncIgnoredClaudeFiles(proj, wt)).toEqual(['.claude/settings.local.json'])
    // permissions removed (otherwise bypasses permission_request), hooks and env carried over
    expect(JSON.parse(readFileSync(join(wt, '.claude', 'settings.local.json'), 'utf8'))).toEqual({ hooks: { Stop: [] }, env: { A: '1' } })
    expect(existsSync(join(wt, 'CLAUDE.local.md'))).toBe(false) // not ignored → not copied
    expect(execSync('git status --porcelain', { cwd: wt }).toString()).toBe('')
    writeFileSync(join(wt, '.claude', 'settings.local.json'), 'eigen')
    expect(syncIgnoredClaudeFiles(proj, wt)).toEqual([]) // do not overwrite existing ones
    expect(readFileSync(join(wt, '.claude', 'settings.local.json'), 'utf8')).toBe('eigen')
    expect(claudeWorktreeProjectDir(proj, { location: { kind: 'local', cwd: wt } })).toBe(proj)
    expect(claudeWorktreeProjectDir(proj, { location: { kind: 'local', cwd: proj } })).toBeNull()
    expect(claudeWorktreeProjectDir(proj, { location: { kind: 'ssh', cwd: wt, host: 'x' } })).toBeNull()
  })

  it('--add-dir carries the project folder', () => {
    const args = buildClaudeArgs({ threadId: 't', projectId: 'p', location: { kind: 'local', cwd: '/wt' }, prompt: 'x', systemContext: '', mcp: { url: '', token: '' } }, [], undefined, { allowedTools: [], disallowedTools: [], addDirs: ['/proj'] })
    expect(args.slice(args.indexOf('--add-dir'), args.indexOf('--add-dir') + 2)).toEqual(['--add-dir', '/proj'])
  })
})
