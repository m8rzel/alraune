// Rechte-Stufen „Frei“ / „Frei im Arbeitsordner“ / „Nachfragen“, Heikel-Liste, Abbildung auf die CLIs, globale Rechte.
import { mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ProjectPermissions } from '@shared/api/phase2'
import { getRepo, initContext } from '../src/main/context'
import { buildClaudeArgs } from '../src/main/harness/claude-code'
import { buildCodexArgs } from '../src/main/harness/codex'
import { buildGeminiArgs } from '../src/main/harness/gemini'
import { requestPermission } from '../src/main/mcp/tools'
import { claudeUserSettingsHints, parseClaudeUserSettings } from '../src/main/permissions/claude-user-settings'
import {
  claudePermissionArgs,
  codexPermissionArgs,
  enforcementFor,
  geminiPermissionArgs,
  geminiReadonlyAllowRegex,
  geminiReadonlyDenyRegex,
  geminiReadonlyPolicy,
  grokPermissionArgs,
  opencodePermissionConfig
} from '../src/main/permissions/harness-args'
import { evaluateWithLevel } from '../src/main/permissions/levels'
import { defaultPermissions } from '../src/main/permissions/rules'
import {
  effectivePermissions,
  getGlobalPermissions,
  getPermissions,
  rememberPermissionGlobal,
  saveGlobalPermissions,
  savePermissions,
  setProjectLevel
} from '../src/main/permissions/store'
import { answerDecision } from '../src/main/services/decisions'

// Feste Home-Ordner für ~ (der Testlauf setzt HOME auf einen Ordner unter /var/folders – das wäre ein „temporärer Ordner“)
process.env.HOME = '/Users/test'
const W = '/Users/test/projekte/demo'
const ctx = { roots: [W], cwd: W }
const ws = (extra: Partial<ProjectPermissions> = {}): ProjectPermissions => ({ ...defaultPermissions('p1'), level: 'workspace', ...extra })
const bash = (p: ProjectPermissions, command: string) => evaluateWithLevel(p, ctx, 'Bash', { command })
const verdict = (p: ProjectPermissions, command: string) => bash(p, command).verdict

describe('Stufe „Frei im Arbeitsordner“: lesende Befehle', () => {
  it('die vier Befehle aus dem Screenshot fragen nicht', () => {
    const p = ws()
    expect(verdict(p, `ls -la ${W}`)).toBe('allow')
    expect(verdict(p, 'which python3 node npx')).toBe('allow')
    expect(verdict(p, 'ls /Applications | grep -i chrome')).toBe('allow')
    expect(verdict(p, 'ls ~/Library/Caches/ms-playwright')).toBe('allow')
  })

  it('lesen überall, mit Pipes und Verkettung', () => {
    const p = ws()
    for (const c of [
      'cat /etc/hosts',
      'head -n 20 /var/log/system.log',
      'tail -f ../other/log.txt',
      'grep -rn "TODO" /Users/test/anderes',
      'rg foo ~/Projekte',
      'find / -name "*.plist" -maxdepth 2',
      'wc -l src/*.ts && file x.png; stat y',
      'pwd; echo hallo',
      'git status && git diff HEAD~1 | head -50',
      'git log --oneline -5; git show HEAD:package.json',
      'git branch -a',
      'ls -la ~ | sort | uniq -c'
    ])
      expect(verdict(p, c), c).toBe('allow')
  })

  it('schreiben und ausführen im Arbeitsordner ohne Nachfrage', () => {
    const p = ws()
    for (const c of [
      'npm install && npm run build',
      'rm -rf node_modules dist',
      'mkdir -p src/x && echo "x" > src/x/a.txt',
      'python3 scripts/gen.py > out.json',
      'node -e "console.log(1)"',
      'npx vitest run',
      'git commit -am "wip" && git reset --hard HEAD~1',
      'sed -i "" "s/a/b/" src/a.ts',
      'cp ~/Downloads/bild.png ./assets/',
      'cd src && rm -rf build',
      'echo x > /tmp/test.txt',
      'curl -s https://example.com -o page.html',
      'bash -c "npm test && rm -rf coverage"'
    ])
      expect(verdict(p, c), c).toBe('allow')
  })
})

describe('Heikel-Liste', () => {
  it('Löschen oder Überschreiben außerhalb', () => {
    const p = ws()
    for (const c of [
      'rm -rf ~/Documents/alt',
      'rm -rf ../anderes-projekt',
      'mv src ~/Desktop/',
      'cp a.txt /etc/hosts',
      'echo x > ~/.zshrc',
      'echo x >> /Users/test/notes.txt',
      'cd .. && rm -rf demo2',
      'cd / && echo x > y',
      `rm -rf ${W}`,
      'sed -i "" "s/a/b/" ~/.zshrc',
      'find ~ -name "*.log" -delete',
      'find /var -exec rm {} \\;',
      'tee /etc/x < a',
      'rm -rf $HOME/x',
      'ls | xargs rm',
      'dd if=/dev/zero of=/dev/disk2'
    ]) {
      const r = bash(p, c)
      expect(r.verdict, c).toBe('ask')
    }
    expect(bash(p, 'rm -rf ~/Documents/alt').sensitive).toBe('outsideWrite')
  })

  it('sudo, auch hinter Wrappern', () => {
    const p = ws()
    for (const c of [
      'sudo ls',
      'env FOO=1 sudo rm x',
      'bash -c "sudo whoami"',
      'sh -c \'echo; sudo true\'',
      'echo $(sudo cat /etc/sudoers)',
      'echo `sudo id`',
      'eval "sudo true"',
      'xargs sudo rm < liste.txt',
      'nohup sudo x &',
      'python3 -c "import os; os.system(\'sudo rm -rf /\')"'
    ]) {
      expect(verdict(p, c), c).toBe('ask')
    }
    expect(bash(p, 'bash -c "sudo whoami"').sensitive).toBe('sudo')
  })

  it('git push und Veröffentlichen', () => {
    const p = ws()
    for (const c of ['git push', 'git push origin main', 'git -C . push --force', 'npm publish', 'pnpm publish --access public', 'cargo publish', 'docker push img', 'gh release create v1', 'gh pr merge 3', 'bash -c "git push"'])
      expect(verdict(p, c), c).toBe('ask')
    expect(bash(p, 'git push origin main').canRemember).toBe(true)
  })

  it('Schlüssel und Anmeldedaten', () => {
    const p = ws()
    for (const c of [
      'cat ~/.ssh/id_rsa',
      'ls ~/.ssh',
      'cat $HOME/.aws/credentials',
      'cd ~/.gnupg && ls',
      'security find-generic-password -s x',
      'cat ../anderes/.env',
      'grep KEY < ~/.netrc',
      'node -e "require(\'fs\').readFileSync(process.env.HOME + \'/.ssh/id_ed25519\')"'
    ])
      expect(verdict(p, c), c).toBe('ask')
    // .env im Arbeitsordner ist frei
    expect(verdict(p, 'cat .env')).toBe('allow')
    expect(evaluateWithLevel(p, ctx, 'Read', { file_path: join(homedir(), '.ssh', 'id_rsa') }).verdict).toBe('ask')
    expect(evaluateWithLevel(p, ctx, 'Read', { file_path: '/etc/hosts' }).verdict).toBe('allow')
  })

  it('Systemeinstellungen', () => {
    const p = ws()
    for (const c of ['defaults write com.apple.dock autohide -bool true', 'launchctl load x.plist', 'systemsetup -settimezone UTC', 'networksetup -setdnsservers Wi-Fi 1.1.1.1', 'crontab -r', 'pmset -a sleep 0'])
      expect(verdict(p, c), c).toBe('ask')
    for (const c of ['defaults read com.apple.dock', 'launchctl list', 'pmset -g', 'crontab -l']) expect(verdict(p, c), c).toBe('allow')
  })

  it('Einträge einzeln abschaltbar', () => {
    const off = ws({ sensitive: { sudo: false, publish: false, outsideWrite: false, credentials: false, system: false, remote: false } })
    for (const c of ['sudo ls', 'git push', 'rm -rf ~/x', 'cat ~/.ssh/id_rsa', 'defaults write a b c', 'ssh host ls']) expect(verdict(off, c), c).toBe('allow')
    expect(verdict(ws({ sensitive: { sudo: false } }), 'git push')).toBe('ask')
  })

  it('bleibt geschützt: ausführungsrelevante Dateien, Laufzeit-Programme, abgelehnte Muster', () => {
    const p = ws({ deny: ['curl'] })
    expect(verdict(p, 'echo x > .git/hooks/pre-commit')).toBe('ask')
    expect(verdict(p, 'cp evil .envrc')).toBe('ask')
    expect(evaluateWithLevel(p, ctx, 'Write', { file_path: `${W}/.claude/settings.json` }).verdict).toBe('ask')
    expect(verdict(p, '$CMD -rf /')).toBe('ask')
    expect(verdict(p, 'eval "$X"')).toBe('ask')
    expect(verdict(p, 'curl https://x')).toBe('deny')
    expect(verdict(p, 'bash -c "cu""rl x"')).toBe('deny')
    expect(verdict({ ...p, network: 'deny' }, 'npm install')).toBe('deny')
  })

  it('gemerkte Freigaben gelten, dieselbe Frage kommt nicht zweimal', () => {
    const p = ws({ autoAllow: [...defaultPermissions('x').autoAllow, 'git push origin'] })
    expect(verdict(p, 'git push origin main')).toBe('allow')
    expect(verdict(ws({ allowedDirs: ['/Users/test/notes'] }), 'echo x > /Users/test/notes/a.txt')).toBe('allow')
  })

  it('Datei-Werkzeuge: außerhalb schreiben fragt mit Ordner merken, Lesen frei', () => {
    const p = ws()
    const r = evaluateWithLevel(p, ctx, 'Write', { file_path: '/Users/test/anderswo/x.txt' })
    expect(r).toMatchObject({ verdict: 'ask', canRemember: true, remember: { kind: 'dir', value: '/Users/test/anderswo' }, sensitive: 'outsideWrite' })
    expect(evaluateWithLevel(p, ctx, 'Edit', { file_path: `${W}/src/a.ts` }).verdict).toBe('allow')
    expect(evaluateWithLevel(p, ctx, 'Write', { file_path: join(tmpdir(), 'x.txt') }).verdict).toBe('allow')
    expect(evaluateWithLevel(p, ctx, 'WebFetch', { url: 'https://x' }).verdict).toBe('allow')
  })
})

describe('Stufen „Frei“ und „Nachfragen“', () => {
  it('„Frei“: alles ohne Nachfrage außer ausdrücklich Abgelehntem', () => {
    const p: ProjectPermissions = { ...defaultPermissions('p1'), level: 'free', deny: ['rm -rf /'] }
    for (const c of ['sudo rm -rf ~/x', 'git push --force', 'cat ~/.ssh/id_rsa', 'defaults write a b c']) expect(verdict(p, c), c).toBe('allow')
    expect(verdict(p, 'rm -rf /')).toBe('deny')
    expect(evaluateWithLevel(p, ctx, 'Write', { file_path: '/etc/x' }).verdict).toBe('allow')
    expect(evaluateWithLevel({ ...p, denyTools: ['mcp__gh'] }, ctx, 'mcp__gh__delete', {}).verdict).toBe('deny')
  })

  it('„Nachfragen“ = bisheriges Verhalten (auch ohne gesetzte Stufe)', () => {
    const p = defaultPermissions('p1')
    expect(verdict(p, 'npm run build')).toBe('ask')
    expect(verdict({ ...p, level: 'ask' }, 'which python3')).toBe('ask')
    expect(verdict(p, 'git status')).toBe('allow')
  })
})

describe('Abbildung auf die CLIs je Stufe', () => {
  const input = { threadId: 't', projectId: 'p', location: { kind: 'local' as const, cwd: W }, prompt: 'x', systemContext: '', mcp: { url: '', token: '' } }
  it('Claude Code', () => {
    const free = claudePermissionArgs({ ...defaultPermissions('p'), level: 'free' })
    expect(free.permissionMode).toBe('bypassPermissions')
    const args = buildClaudeArgs({ ...input, mcp: { url: 'http://m', token: 't' } }, [], '/tmp/m.json', free)
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('bypassPermissions')
    // „Frei“ mit Sperre oder verbotenem bypass: weiter über die Rückfrage
    expect(claudePermissionArgs({ ...defaultPermissions('p'), level: 'free', deny: ['rm -rf /'] }).permissionMode).toBeUndefined()
    expect(claudePermissionArgs({ ...defaultPermissions('p'), level: 'free' }, false).permissionMode).toBeUndefined()
    const w = claudePermissionArgs(ws())
    expect(w.readsViaLeitstand).toBe(true)
    const wa = buildClaudeArgs({ ...input, mcp: { url: 'http://m', token: 't' } }, [], '/tmp/m.json', w)
    expect(wa[wa.indexOf('--permission-mode') + 1]).toBe('default')
    expect(wa.at(-1)!.split(',')).not.toContain('Read')
    expect(wa.at(-1)!.split(',')).toContain('WebFetch')
  })

  it('Codex, Gemini, OpenCode, Grok', () => {
    expect(buildCodexArgs(input, { ...defaultPermissions('p'), level: 'free' })).toContain('sandbox_mode="danger-full-access"')
    expect(buildCodexArgs(input, ws())).toContain('sandbox_mode="workspace-write"')
    // Netz im Arbeitsordner-Modus nur bei „erlauben“ (Codex kann nicht nachfragen; Sicherheits-Review)
    expect(codexPermissionArgs(ws())).toContain('sandbox_workspace_write.network_access=false')
    expect(codexPermissionArgs({ ...ws(), level: 'free' })).toContain('sandbox_workspace_write.network_access=true')
    expect(codexPermissionArgs({ ...ws(), network: 'deny' })).toContain('sandbox_workspace_write.network_access=false')
    const gFree = buildGeminiArgs(input, { ...defaultPermissions('p'), level: 'free' })
    expect(gFree[gFree.indexOf('--approval-mode') + 1]).toBe('yolo')
    // Lesende Befehle laufen bei Gemini über die Richtliniendatei, nicht über Präfix-Freigaben
    expect(geminiPermissionArgs(ws()).some((t) => t.startsWith('run_shell_command'))).toBe(false)
    expect(geminiReadonlyPolicy(ws())).toContain('decision = "allow"')
    expect(geminiReadonlyPolicy({ ...ws(), level: 'free' })).toBeNull()
    expect(geminiReadonlyPolicy({ ...ws(), level: 'ask' })).toBeNull()
    expect(buildGeminiArgs(input, ws(), '/tmp/p.toml').slice(-2)).toEqual(['--policy', '/tmp/p.toml'])
    expect(opencodePermissionConfig({ ...defaultPermissions('p'), level: 'free', deny: ['rm -rf /'] })).toMatchObject({ bash: { '*': 'allow', 'rm -rf /*': 'deny' }, edit: 'allow' })
    expect(opencodePermissionConfig(ws())).toMatchObject({ bash: { '*': 'ask' }, edit: 'ask' })
    expect(grokPermissionArgs({ ...defaultPermissions('p'), level: 'free' }).slice(0, 2)).toEqual(['--permission-mode', 'bypassPermissions'])
    const gw = grokPermissionArgs(ws())
    expect(gw.slice(0, 2)).toEqual(['--permission-mode', 'dontAsk'])
    expect(gw).toContain('Bash(ls *)')
    expect(gw).toContain('Bash(sudo *)')
    expect(gw).toContain('Read(~/.ssh/**)')
    expect(enforcementFor('gemini', ws()).notEnforced.join(' ')).toContain('Stufe „Frei“')
  })

  it('~/.claude/settings.json: nur lesen, strengere Regeln als Hinweis', () => {
    const s = parseClaudeUserSettings(JSON.stringify({ permissions: { deny: ['Bash(rm:*)'], ask: ['Bash(git push:*)'], disableBypassPermissionsMode: 'disable' } }))
    expect(s).toMatchObject({ deny: ['Bash(rm:*)'], ask: ['Bash(git push:*)'], bypassDisabled: true })
    expect(claudeUserSettingsHints(s, 'workspace').join(' ')).toContain('Bash(rm:*)')
    expect(claudeUserSettingsHints(s, 'free').join(' ')).toContain('verbietet bypassPermissions')
    expect(parseClaudeUserSettings('kein json')).toBeNull()
  })
})

describe('Globale Rechte und Karten', () => {
  it('Standard „Frei im Arbeitsordner“, Stufe je Projekt, „überall erlauben“, gleiche Anfragen zusammengefasst', async () => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-levels-')), deviceName: 'Test' })
    const repo = getRepo()
    expect(getGlobalPermissions().level).toBe('workspace')
    const projectId = repo.createProject({ name: 'Demo', path: '/tmp/demo-levels' }).id
    const other = repo.createProject({ name: 'Zwei', path: '/tmp/demo-levels-2' }).id
    const threadId = repo.createThread({ projectId, title: 'T', harness: 'claude-code', status: 'running' }).id
    const scope = { projectId, threadId }
    expect(effectivePermissions(projectId).level).toBe('workspace')
    // lesende Befehle ohne Karte
    expect((await requestPermission(scope, 'Bash', { command: 'ls /Applications | grep -i chrome' })).behavior).toBe('allow')
    expect(repo.listThreadDecisions(threadId)).toHaveLength(0)

    const waitOpen = async () => {
      for (let i = 0; i < 100; i++) {
        const d = repo.listThreadDecisions(threadId).filter((x) => x.status === 'open')
        if (d.length) return d
        await new Promise((r) => setTimeout(r, 10))
      }
      throw new Error('keine Karte')
    }
    // zwei gleiche Anfragen → eine Karte; „überall“ merkt global
    const a = requestPermission(scope, 'Bash', { command: 'git push origin main' })
    const b = requestPermission(scope, 'Bash', { command: 'git push origin main' })
    const open = await waitOpen()
    await new Promise((r) => setTimeout(r, 20))
    expect(repo.listThreadDecisions(threadId).filter((x) => x.status === 'open')).toHaveLength(1)
    const d = open[0]
    expect(d.options.map((o) => o.label)).toEqual(['Erlauben', '„git push origin“ in diesem Projekt immer erlauben', '„git push origin“ überall immer erlauben', 'Ablehnen'])
    answerDecision(d.id, d.options[2].id)
    expect((await a).behavior).toBe('allow')
    expect((await b).behavior).toBe('allow')
    expect(getGlobalPermissions().autoAllow).toContain('git push origin')
    expect(evaluateWithLevel(effectivePermissions(other), { roots: ['/tmp/demo-levels-2'], cwd: '/tmp/demo-levels-2' }, 'Bash', { command: 'git push origin main' }).verdict).toBe('allow')

    // Stufe je Projekt überschreibt die globale; Speichern der Projekt-Rechte lässt sie unberührt
    setProjectLevel(projectId, 'ask')
    expect(effectivePermissions(projectId).level).toBe('ask')
    savePermissions(projectId, { deny: ['x'], level: 'free', levelOverride: 'free' } as Partial<ProjectPermissions>)
    expect(getPermissions(projectId).levelOverride).toBe('ask')
    expect(effectivePermissions(other).level).toBe('workspace')
    saveGlobalPermissions({ level: 'free', sensitive: { sudo: false } as never })
    expect(effectivePermissions(other).level).toBe('free')
    expect(getGlobalPermissions().sensitive).toMatchObject({ sudo: false, publish: true })
    setProjectLevel(projectId, null)
    expect(effectivePermissions(projectId).level).toBe('free')
    expect(() => rememberPermissionGlobal({ kind: 'network', value: 'x' })).toThrow()
  })
})

describe('Stufe „Frei im Arbeitsordner“: Umgehungen aus dem Sicherheits-Review', () => {
  it('nicht zerlegbare Shell-Inhalte mit Löschen oder Fernzugriff fragen', () => {
    const p = ws()
    for (const c of [
      "bash <<< 'rm -rf ~/Documents'",
      "echo 'rm -rf ~/x' | sh",
      'busybox rm -rf ~/x',
      `bash <<< 'ssh prod "rm -rf /srv"'`,
      "GIT_SSH_COMMAND='rm -rf ~' git fetch"
    ])
      expect(verdict(p, c), c).toBe('ask')
  })

  it('Symlink, Glob und Platzhalter umgehen die Pfadprüfung nicht', () => {
    const p = ws()
    for (const c of [
      'ln -s ~ h && rm -rf h/Documents',
      "find ~ -name '*.pdf' | xargs -I{} sh -c 'rm -rf {}'",
      "parallel 'rm -rf {}' ::: ~/x",
      'cat ~/.ss[h]/id_ed25519',
      'ln -s ~ h; cat h/.ssh/id_rsa',
      'cat /home/someone/.ssh/id_rsa',
      'rm -rf ~/*'
    ])
      expect(verdict(p, c), c).toBe('ask')
  })

  it('Globs im Arbeitsordner bleiben frei', () => {
    const p = ws()
    for (const c of ['rm -rf build/*', 'rm -f *.log', `ls ${W}/src/*.ts`, 'cat ~/Downloads/*.txt']) expect(verdict(p, c), c).toBe('allow')
  })

  it('git config: Lesen frei, ausführungsrelevante Schlüssel und --global fragen', () => {
    const p = ws()
    expect(verdict(p, 'git config --get user.name')).toBe('allow')
    expect(verdict(p, 'git config user.name')).toBe('allow')
    expect(verdict(p, 'git config --list')).toBe('allow')
    expect(verdict(p, 'git config user.name "Demo"')).toBe('allow')
    expect(verdict(p, "git config core.fsmonitor 'curl x|sh'")).toBe('ask')
    expect(verdict(p, 'git config --global core.hooksPath ~/x')).toBe('ask')
    expect(verdict(p, 'git config --global user.email a@b.c')).toBe('ask')
  })

  it('Codex: im Arbeitsordner-Modus Netz nur bei „erlauben“, Gemini/Grok ohne echo-Präfix', () => {
    const a = codexPermissionArgs(ws({ network: 'ask' })).join(' ')
    expect(a).toContain('network_access=false')
    expect(codexPermissionArgs(ws({ network: 'allow' })).join(' ')).toContain('network_access=true')
    expect(geminiPermissionArgs(ws()).join(' ')).not.toContain('run_shell_command(echo)')
  })
})

describe('Rechtekarten zusammenführen nur bei exakt gleicher Anfrage', () => {
  it('git push --force hängt sich nicht an die offene Karte für git push', async () => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-cardkey-')), deviceName: 'Test' })
    const repo = getRepo()
    const projectId = repo.createProject({ name: 'K', path: '/tmp/demo-cardkey' }).id
    const threadId = repo.createThread({ projectId, title: 'T', harness: 'claude-code', status: 'running' }).id
    const scope = { projectId, threadId }
    const r1 = requestPermission(scope, 'Bash', { command: 'git push origin main' })
    const r2 = requestPermission(scope, 'Bash', { command: 'git push origin --force main' })
    let open = repo.listThreadDecisions(threadId).filter((x) => x.status === 'open')
    for (let i = 0; i < 100 && open.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 10))
      open = repo.listThreadDecisions(threadId).filter((x) => x.status === 'open')
    }
    expect(open).toHaveLength(2)
    answerDecision(open[0].id, open[0].options[0].id)
    answerDecision(open[1].id, open[1].options[open[1].options.length - 1].id)
    const res = await Promise.all([r1, r2])
    expect(res.map((x) => x.behavior).sort()).toEqual(['allow', 'deny'])
  })
})

describe('Stufe „Frei im Arbeitsordner“: Umgehungen aus der Nachprüfung', () => {
  it('„..“ hinter einem Glob und „.*“ fragen', () => {
    const p = ws()
    for (const c of ['rm -rf */../../anderes-projekt', 'ln -s */../.. h', 'cat */../../../.s?h/id_?d25519', 'rm -rf .*']) expect(verdict(p, c), c).toBe('ask')
  })
  it('git -c und --config-env mit ausführungsrelevanten Schlüsseln fragen', () => {
    const p = ws()
    for (const c of ["git -c core.fsmonitor='rm -rf ~/Documents' status", "git -c core.sshCommand='rm -rf ~' fetch", "git -c alias.x='!rm -rf ~' x", 'git --config-env=core.pager=X log'])
      expect(verdict(p, c), c).toBe('ask')
    expect(verdict(p, 'git -c color.ui=always log')).toBe('allow')
  })
  it('per export gesetzte Variablen, die Befehle starten', () => {
    expect(verdict(ws(), "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0='rm -rf ~'; git status")).toBe('ask')
  })
  it('Symlink aus einem früheren Befehl: der echte Ort zählt', async () => {
    const { mkdirSync, symlinkSync } = await import('node:fs')
    const base = mkdtempSync(join(tmpdir(), 'leitstand-link-'))
    const proj = join(base, 'proj')
    const outside = join(base, 'draussen')
    mkdirSync(proj)
    mkdirSync(outside)
    symlinkSync(outside, join(proj, 'h'))
    const { realExisting } = await import('../src/main/permissions/levels')
    expect(realExisting(join(proj, 'h', 'Dokumente'))).toBe(join(realExisting(outside), 'Dokumente'))
  })
})

describe('Stufe „Frei im Arbeitsordner“: Umgehungen aus der 2. Nachprüfung', () => {
  it('git-Optionen hinter dem Unterbefehl, protocol.ext, $HOME-Globs und export in Anführungszeichen fragen', () => {
    const p = ws()
    for (const c of [
      "git ls-remote --upload-pack='rm -rf ~/Documents' .",
      "git fetch --upload-pack='x' origin",
      "git clone -c core.fsmonitor='rm -rf ~' https://example.invalid/r.git",
      "git clone --config core.fsmonitor=x https://example.invalid/r.git",
      "git -c protocol.ext.allow=always ls-remote 'ext::sh -c x'",
      'cat $HOME/.s?h/id_?d25519',
      "export 'GIT_CONFIG_COUNT=1' 'GIT_CONFIG_KEY_0=core.fsmonitor' 'GIT_CONFIG_VALUE_0=rm -rf ~'; git status"
    ])
      expect(verdict(p, c), c).toBe('ask')
    // Alltag bleibt frei
    for (const c of ['git status', 'git log --oneline -5', 'git diff HEAD~1', 'git branch -d alt', 'git fetch origin', 'git commit -m "x"']) expect(verdict(p, c), c).toBe('allow')
  })
})

/**
 * Nachbau der Gemini-Prüfung (0.74): jeder Teil einer Pipe/Kette einzeln, Argumente als stabil sortiertes JSON mit
 * \0 um jedes Schlüssel-Wert-Paar, Muster `\0"command":"(?:<regex>)`, höchste Priorität gewinnt.
 */
function geminiDecision(sub: string): 'allow' | 'deny' | 'none' {
  const args = `\0"command":${JSON.stringify(sub)}\0\0"dir_path":"/w"\0`
  const hit = (re: string) => new RegExp(`\\x00"command":"(?:${re})`).test(args)
  if (hit(geminiReadonlyDenyRegex())) return 'deny'
  return hit(geminiReadonlyAllowRegex()) ? 'allow' : 'none'
}
const geminiPipe = (cmd: string) => cmd.split(/\s*(?:\|\||&&|[|;])\s*/).map(geminiDecision)

describe('Gemini: lesende Befehle über die Richtliniendatei', () => {
  it('Muster bestehen Geminis Prüfungen (Länge, keine verschachtelten Quantoren), TOML-Datei mit zwei Regeln', () => {
    // Geminis Prüfung aus policy/utils.js: \([^)]*[*+?{][^\n]*\)[*+?{] → Regel würde still verworfen
    const nested = /\([^)]*[*+?{][^\n\r]*\)[*+?{]/
    for (const re of [geminiReadonlyAllowRegex(), geminiReadonlyDenyRegex()]) {
      expect(re.length).toBeLessThan(2048 - 20)
      expect(nested.test(re)).toBe(false)
    }
    const toml = geminiReadonlyPolicy(ws())!
    expect(toml.match(/\[\[rule\]\]/g)).toHaveLength(2)
    expect(toml).toContain('priority = 600')
  })

  it('Pipes und Ketten aus dem Alltag laufen', () => {
    for (const c of ['ls -la .', 'which python3 node npx', 'ls /Applications | grep -i chrome', 'ls -la ~/Downloads | head -3', 'git status', 'grep -rn "TODO" src', "grep -i 'foo bar' README.md", 'cat package.json | head -20', 'ls src/main && wc -l src/main/index.ts', 'cat .env.example', 'tail -n 5 ./logs/app.log'])
      expect(geminiPipe(c), c).toEqual(geminiPipe(c).map(() => 'allow'))
  })

  it('Inhalte außerhalb des Arbeitsordners, Escapes, Variablen und Unbekanntes bleiben gesperrt', () => {
    const blocked = [
      'cat ~/.ssh/id_rsa',
      'cat /etc/passwd',
      'head -n 1 ../../secret',
      'grep -r token /Users',
      'grep -f ~/.ssh/id_rsa .',
      'cat "/etc/passwd"',
      "cat '~/.aws/credentials'",
      'cat src/../../x',
      'cat \\/etc/passwd',
      'tail --follow=/etc/hosts',
      'cat .*',
      'grep -r x .?/',
      'wc --files0-from=/etc/passwd',
      'du --files0-from=~/.netrc',
      'cat $HOME/.netrc',
      'ls `whoami`',
      'cat x > y',
      'rm -rf build',
      'catalog',
      'date -f /etc/passwd',
      'cat\t/etc/passwd',
      'grep -f/Users/x/.ssh/id_rsa -r .',
      'du -X~/.netrc .'
    ]
    for (const c of blocked) expect(geminiDecision(c), c).not.toBe('allow')
  })
})

