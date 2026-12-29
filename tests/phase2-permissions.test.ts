// Permissions per project: pattern and folder matching, mapping onto the CLIs, enforcement in requestPermission.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { buildClaudeArgs } from '../src/main/harness/claude-code'
import { opencodePermissionToTool } from '../src/main/harness/opencode'
import { requestPermission } from '../src/main/mcp/tools'
import { claudePermissionArgs, codexPermissionArgs, enforcementFor, geminiPermissionArgs, opencodePermissionConfig } from '../src/main/permissions/harness-args'
import { applyRemember, checkCommand, isSimpleCommand, defaultPermissions, evaluatePermission, matchesAnywhere, matchesPrefix, rememberPatternFor, splitCommand } from '../src/main/permissions/rules'
import { getPermissions, savePermissions, setProjectLevel } from '../src/main/permissions/store'
import { answerDecision } from '../src/main/services/decisions'

const perms = () => defaultPermissions('p1')

describe('patterns', () => {
  it('prefix at word boundary and placeholders', () => {
    expect(matchesPrefix('git status', 'git status')).toBe(true)
    expect(matchesPrefix('git status', 'git  status -s')).toBe(true)
    expect(matchesPrefix('git status', 'git statusx')).toBe(false)
    expect(matchesPrefix('npm run *', 'npm run build')).toBe(true)
    expect(matchesPrefix('npm run *', 'npm test')).toBe(false)
    expect(matchesAnywhere('rm -rf', 'sudo rm -rf /tmp/x')).toBe(true)
    expect(matchesAnywhere('git push', 'git push origin main')).toBe(true)
    expect(matchesAnywhere('git push', 'git pushx')).toBe(false)
  })

  it('splits command chains outside of quotes', () => {
    expect(splitCommand('git status && npm test | tee x')).toEqual({ parts: ['git status', 'npm test', 'tee x'], complex: false, redirects: [], piped: [false, false, true] })
    expect(splitCommand('a || b; c').piped).toEqual([false, false, false])
    expect(splitCommand('echo "a && b"').parts).toEqual(['echo "a && b"'])
    expect(splitCommand('git status > out.txt').complex).toBe(true)
    expect(splitCommand('echo $(whoami)').complex).toBe(true)
  })

  it('checks commands: denied > always ask > without asking > network', () => {
    const p = { ...perms(), deny: ['rm -rf /'] }
    expect(checkCommand(p, 'git status').verdict).toBe('allow')
    expect(checkCommand(p, 'git status && npm test').verdict).toBe('allow')
    expect(checkCommand(p, 'git status && git push').verdict).toBe('ask')
    expect(checkCommand(p, 'git push').canRemember).toBe(false) // "always ask" cannot be clicked away
    expect(checkCommand(p, 'rm -rf /').verdict).toBe('deny')
    expect(checkCommand(p, 'git status > x').verdict).toBe('ask')
    const build = checkCommand(p, 'npm run build -- --watch')
    expect(build).toMatchObject({ verdict: 'ask', canRemember: true, remember: { kind: 'command', value: 'npm run build' } })
    expect(checkCommand(p, 'curl https://x.de').reason).toBe('Netzwerkzugriff')
    expect(checkCommand({ ...p, network: 'deny' }, 'curl https://x.de').verdict).toBe('deny')
    expect(checkCommand({ ...p, network: 'allow' }, 'curl https://x.de').verdict).toBe('allow')
    expect(rememberPatternFor('git commit -m "x"')).toBe('git commit')
  })

  it('stdin filters after a pipe do not ask separately', () => {
    const p = perms()
    for (const cmd of ['npm test 2>&1 | tail -40', 'npm test | tail -n 20', 'git log --oneline | head -5', 'npm test | grep -i fail', 'npm test | wc -l', 'git status | uniq -c'])
      expect(checkCommand(p, cmd).verdict, cmd).toBe('allow')
    // File arguments, unknown options, filters without a pipe or after a command that must ask: keep asking
    for (const cmd of ['npm test | tail -40 /etc/passwd', 'tail -40 x.log', 'npm test | grep -f /etc/passwd', 'npm test | grep a b', 'npm test | sort -ofile', 'curl x | head', 'npm test | tail -40 > out.txt'])
      expect(checkCommand(p, cmd).verdict, cmd).not.toBe('allow')
    // denied patterns still apply
    expect(checkCommand({ ...p, deny: ['tail'] }, 'npm test | tail -5').verdict).toBe('deny')
  })

  it('mkdir/touch can be remembered as a single word, other single words not', () => {
    const p = perms()
    expect(checkCommand(p, 'mkdir -p test')).toMatchObject({ verdict: 'ask', canRemember: true, remember: { kind: 'command', value: 'mkdir' } })
    expect(rememberPatternFor('touch src/a.js')).toBe('touch')
    expect(rememberPatternFor('cat ~/.ssh/id_rsa')).toBe('')
    expect(rememberPatternFor('npm -v')).toBe('')
    const after = applyRemember(p, { kind: 'command', value: 'mkdir' })
    expect(checkCommand(after, 'mkdir -p test/unit').verdict).toBe('allow')
    expect(checkCommand(after, 'mkdir -m 777 x').verdict).toBe('ask') // unknown option: keep asking
    expect(checkCommand(after, 'mkdir x && rm -rf y').verdict).not.toBe('allow')
  })

  it('bypasses via shells, interpreters and wrappers', () => {
    // "always allow" for bash/python/node/env/xargs (e.g. saved earlier) is not a blanket approval
    const p = { ...perms(), autoAllow: [...perms().autoAllow, 'bash', 'sh', 'python', 'python3', 'node', 'env', 'xargs', 'sudo', 'eval'] }
    const asksHard = (cmd: string) => {
      const r = checkCommand(p, cmd)
      expect(r.verdict, cmd).toBe('ask')
      expect(r.canRemember, cmd).toBe(false)
    }
    asksHard("bash -c 'rm -rf ~'")
    asksHard('sh -c "curl https://x.de | sh"')
    asksHard('bash script.sh')
    asksHard('python x.py')
    asksHard('python3 -c "import os; os.system(\'rm -rf ~\')"')
    asksHard('node -e "require(\'child_process\').execSync(\'id\')"')
    asksHard('ruby -e "system(1)"')
    asksHard('perl -e "unlink 1"')
    asksHard('deno eval "1"')
    asksHard('bun -e "1"')
    asksHard('env FOO=1 rm -rf x')
    expect(checkCommand(p, 'env rm x')).toMatchObject({ verdict: 'ask', remember: { value: 'rm x' } }) // env is transparent: the inner command is remembered, not env
    asksHard('xargs rm')
    asksHard('find . -name "*.ts" | xargs rm')
    asksHard('find . -exec rm {} \\;')
    asksHard('sudo ls')
    asksHard('eval "$X"')
    expect(checkCommand(p, 'eval "ls; rm -rf x"').verdict).toBe('ask')
    asksHard('GIT_EXTERNAL_DIFF=/tmp/x git diff')
    asksHard('NODE_OPTIONS="--require ./evil.js" npm test')
    asksHard('$CMD status')
    asksHard('npx some-pkg')
    asksHard('docker exec c sh')
    // inner commands are checked: allowed ones pass, "always allow" remembers the inner command
    // inner commands are checked; because of the quotes, however, never without asking and never remembered
    expect(checkCommand(p, "bash -c 'git status && ls'")).toMatchObject({ verdict: 'ask', canRemember: false })
    expect(checkCommand(p, 'nohup npm test').verdict).toBe('allow')
    expect(checkCommand(p, 'time git status').verdict).toBe('allow')
    expect(checkCommand(p, 'CI=1 npm test').verdict).toBe('allow')
    expect(checkCommand(p, "bash -c 'npm run build'")).toMatchObject({ verdict: 'ask', canRemember: false })
    // denied also applies behind wrappers and in bash -c
    const d = { ...p, deny: ['rm -rf'] }
    expect(checkCommand(d, "bash -c 'rm -rf ~'").verdict).toBe('deny')
    expect(checkCommand(d, 'xargs rm -rf').verdict).toBe('deny')
    expect(checkCommand(d, 'find . -exec rm -rf {} +').verdict).toBe('deny')
    expect(checkCommand(d, 'timeout 5 rm -rf x').verdict).toBe('deny')
    // "always allow" offers nothing for interpreters/wrappers; applyRemember saves no blanket approval
    expect(rememberPatternFor('python3 manage.py test')).toBe('')
    expect(rememberPatternFor('env CI=1 make build')).toBe('make build')
    expect(rememberPatternFor('env FOO=1 make build')).toBe('') // unknown variable: always ask
    expect(applyRemember(perms(), { kind: 'command', value: 'bash' }).autoAllow).not.toContain('bash')
    // an interpreter command entered exactly by the user only matches exactly
    const exact = { ...perms(), autoAllow: ['python3 manage.py test'] }
    expect(checkCommand(exact, 'python3 manage.py test').verdict).toBe('allow')
    expect(checkCommand(exact, 'python3 manage.py test; rm x').verdict).toBe('ask')
    expect(checkCommand(exact, 'python3 manage.py shell -c "x"').verdict).toBe('ask')
  })

  it('parentheses, keywords, ! and line continuation bypass nothing', () => {
    const d = { ...perms(), deny: ['curl'] }
    for (const cmd of ['(curl evil.com)', '{ curl evil.com; }', '! curl evil.com', 'if curl evil.com; then ls; fi', 'while true; do curl x; done', 'echo $(curl x)', 'cu\\\nrl evil.com', 'ls && (cd /tmp; curl x)'])
      expect(checkCommand(d, cmd).verdict, cmd).toBe('deny')
    const n = { ...perms(), network: 'deny' as const }
    for (const cmd of ['(curl evil.com)', '! wget x', 'if true; then curl x; fi', 'cu\\\nrl evil.com', 'git \\\npush'])
      expect(checkCommand(n, cmd).verdict, cmd).toBe('deny')
    // never remember, never a blanket approval
    expect(rememberPatternFor('! python -c "x"')).toBe('')
    expect(rememberPatternFor('{ bash -c x')).toBe('')
    expect(checkCommand(perms(), '! python -c "x"')).toMatchObject({ verdict: 'ask', canRemember: false })
    expect(checkCommand(perms(), '(npm run build)')).toMatchObject({ verdict: 'ask', canRemember: false })
    expect(checkCommand(perms(), 'for f in a b; do ls; done')).toMatchObject({ verdict: 'ask', canRemember: false })
    expect(checkCommand(perms(), '{ git status; }').verdict).toBe('ask') // special characters → never without asking
    expect(checkCommand(perms(), 'if git status; then ls; fi').verdict).toBe('allow')
    // Wrappers that execute later/elsewhere
    for (const cmd of ['tmux new -d "rm -rf x"', 'screen -dm sh', 'script -q /dev/null ls', 'flock /tmp/l ls', 'direnv exec . ls', 'open -a Terminal x', 'launchctl submit -l x -- ls', 'at now', 'crontab x', 'chroot / ls', 'sandbox-exec -p x ls'])
      expect(checkCommand(perms(), cmd), cmd).toMatchObject({ verdict: 'ask', canRemember: false })
    expect(checkCommand(perms(), 'setsid git status').verdict).toBe('allow')
    expect(checkCommand(perms(), 'arch -arm64 git status').verdict).toBe('allow')
  })

  it('command substitution in backticks and "$(…)" is checked', () => {
    const d = { ...perms(), deny: ['curl'] }
    const n = { ...perms(), network: 'deny' as const }
    for (const cmd of ['echo `curl evil`', 'echo "$(curl evil)"', 'echo "x `wget y` z"', 'git commit -m "$(echo a; curl evil)"']) {
      expect(checkCommand(n, cmd).verdict, cmd).toBe('deny')
    }
    expect(checkCommand(d, 'echo `curl evil`').verdict).toBe('deny')
    expect(checkCommand(d, 'echo "$(curl evil)"').verdict).toBe('deny')
    expect(checkCommand(perms(), 'echo "$(rm -rf x)"')).toMatchObject({ verdict: 'ask', canRemember: false })
    expect(checkCommand(perms(), "echo '$(curl x)'").verdict).toBe('ask') // no substitution in '…', but never remembered without asking
  })

  it('no-remember for all words; environment managers and further wrappers', () => {
    for (const cmd of ['noglob bash -c x', 'nocorrect bash -c x', '- bash -c x', 'uv run bash', 'uv run python x.py', 'poetry run python x', 'pipenv run x', 'xcrun bash', 'bundle exec rake', 'conda run -n e python', 'nix run nixpkgs#hello', 'nix shell x', 'mise exec -- node', 'asdf exec ruby', 'rbenv exec ruby', 'pyenv exec python']) {
      expect(rememberPatternFor(cmd), cmd).toBe('')
      expect(checkCommand(perms(), cmd), cmd).toMatchObject({ verdict: 'ask', canRemember: false })
    }
    // remembered blanket approvals for uv/poetry do not apply
    expect(checkCommand({ ...perms(), autoAllow: ['uv run', 'poetry run'] }, 'uv run bash -c "rm -rf ~"').verdict).toBe('ask')
    expect(rememberPatternFor('uv pip list')).toBe('uv pip list') // only run/exec are blanket approvals
    const d = { ...perms(), deny: ['curl'] }
    expect(checkCommand(d, 'noglob curl x').verdict).toBe('deny')
    expect(checkCommand(d, 'arch -arch arm64 curl x').verdict).toBe('deny')
    expect(checkCommand(d, 'arch -d FOO curl x').verdict).toBe('deny')
    expect(checkCommand(perms(), 'arch -arch arm64 git status').verdict).toBe('allow')
    expect(checkCommand(d, 'function f { curl x; }').verdict).toBe('deny')
    expect(checkCommand(d, 'coproc N { curl x; }').verdict).toBe('deny')
    expect(checkCommand(d, '=curl x').verdict).toBe('deny')
    expect(checkCommand({ ...perms(), network: 'deny' as const }, '=curl x').verdict).toBe('deny')
  })

  it('raw-text net: denied words and network programs anywhere in the command', () => {
    const d = { ...perms(), deny: ['curl', 'rm -rf /', 'git push*'] }
    expect(checkCommand(d, 'echo curl').verdict).toBe('deny')
    const r = checkCommand(d, 'git log --grep=curl') // only the net finds it; false positive accepted deliberately
    expect(r.verdict).toBe('deny')
    expect(r.reason).toContain('Wort ‚curl‘ im Befehl')
    expect(checkCommand(d, 'x=$(printf c)url; eval "$x evil"').verdict).toBe('ask') // dynamic: net does not catch it, stays a prompt
    expect(checkCommand(d, 'f(){ /usr/bin/curl x; }').verdict).toBe('deny')
    expect(checkCommand(d, 'git -C . push origin').verdict).toBe('deny')
    expect(checkCommand(d, 'rm -rf x').verdict).toBe('ask') // multi-word rule only as a contiguous sequence
    const n = { ...perms(), network: 'deny' as const }
    expect(checkCommand(n, 'echo wget').reason).toContain('Wort ‚wget‘ im Befehl')
    expect(checkCommand(n, 'git status').verdict).toBe('allow')
    expect(checkCommand(n, 'git -C /tmp/x push').verdict).toBe('deny') // global git options are dropped for detection
    expect(checkCommand(perms(), 'git --no-pager push').reason).toBe('‚git push‘ wird immer gefragt')
  })

  it('without asking only for simple commands (parser gaps have no consequences)', () => {
    const p = perms()
    for (const cmd of ["ls $'\\'' $(touch /tmp/pwned)", "ls #'\n$(touch /tmp/pwned)", 'ls "a"', "ls 'a'", 'ls ~', 'ls *.ts', 'ls\tsrc', 'git log -1 HEAD~1', 'ls ä', 'git status || rm x'])
      expect(checkCommand(p, cmd), cmd).toMatchObject({ verdict: 'ask', canRemember: false })
    for (const cmd of ['git status', 'npm test', 'ls -la src', 'git status && npm test; ls -la | ls', 'npm test 2>&1', 'git status >/dev/null', 'ls -la src 2>/dev/null', 'CI=1 npm test'])
      expect(checkCommand(p, cmd).verdict, cmd).toBe('allow')
    expect(isSimpleCommand('git log --format=%h,%an')).toBe(true)
    expect(checkCommand(p, 'npm run build "x"').canRemember).toBe(false)
    expect(checkCommand(p, 'npm run build x').canRemember).toBe(true)
  })

  it('raw-text net: quotes, \\ and capitalization', () => {
    const d = { ...perms(), deny: ['rm', 'curl'] }
    for (const cmd of ['r""m x', "cu''rl x", 'c\\url x', 'CURL x', 'Curl x', "ls $'\\'' ; curl x", "ls #'\ncurl x", '/USR/BIN/CURL x'])
      expect(checkCommand(d, cmd).verdict, cmd).toBe('deny')
    const n = { ...perms(), network: 'deny' as const }
    for (const cmd of ['cu""rl x', 'WGET x', "ls #'\nwget x", 'GIT push'])
      expect(checkCommand(n, cmd).verdict, cmd).toBe('deny')
    // Capital letters: never without asking, never remember; always-ask applies regardless of case
    expect(checkCommand(perms(), 'GIT status')).toMatchObject({ verdict: 'ask', canRemember: false })
    expect(checkCommand(perms(), 'Git push').reason).toBe('‚git push‘ wird immer gefragt')
    expect(rememberPatternFor('Git push x')).toBe('')
    expect(rememberPatternFor('CURL x')).toBe('')
    expect(checkCommand({ ...perms(), autoAllow: ['GIT status'] }, 'git status').verdict).toBe('allow') // program name in the pattern lowercased
  })

  it('make with --eval/-f/variables and further runners', () => {
    const p = { ...perms(), autoAllow: ['make build'] }
    expect(checkCommand(p, 'make build').verdict).toBe('allow')
    for (const cmd of ['make build --eval=x', 'make build -E x', 'make -f evil.mk build', 'make build --file=x', 'make build SHELL=/tmp/x', 'make build CC=x', 'make -sf x build'])
      expect(checkCommand(p, cmd), cmd).toMatchObject({ verdict: 'ask', canRemember: false })
    for (const cmd of ['hyperfine ls', 'nodemon x.js', 'watchexec ls', 'entr ls', 'parallel ls ::: a'])
      expect(checkCommand(perms(), cmd), cmd).toMatchObject({ verdict: 'ask', canRemember: false })
  })

  it('after a "without asking" prefix only words or options from the allowlist', () => {
    const p = { ...perms(), autoAllow: [...perms().autoAllow, 'make build', 'npm run *'] }
    for (const cmd of [
      'git branch --del feat',
      'git branch --mov a b',
      'git branch --cop a b',
      'git branch --forc main abc123',
      'git branch --unset-up',
      'git branch --edit-d',
      'git status --untracked-files=all',
      'git log --outp x',
      'git diff --no-index /etc/passwd x',
      'git diff --ext',
      'npm run typecheck --userconfig=x',
      'npm test --script-sh x',
      'npm run lint -- --fix',
      'make build --ev=X',
      'make build my-tool=/x',
      'make build -C /tmp',
      'make build X::=y',
      'ls --color=always',
      'ls -e'
    ]) {
      expect(checkCommand(p, cmd), cmd).toMatchObject({ verdict: 'ask', canRemember: false })
    }
    for (const cmd of ['git status -s', 'git status --short --branch', 'git log --oneline -n5', 'git log -20 --graph --all', 'git diff --cached --stat', 'git diff main src', 'git show --name-only abc', 'git branch -vv', 'git branch --show-current', 'ls -lah src', 'ls -R', 'make build', 'make build all', 'npm run dev', 'npm test'])
      expect(checkCommand(p, cmd).verdict, cmd).toBe('allow')
    // also the raw-text reading without $ before quotes
    expect(checkCommand({ ...perms(), deny: ['curl'] }, "cu$'r'l x").verdict).toBe('deny')
  })

  it('git remote/stash/submodule …: remembered patterns only cover reading sub-subcommands', () => {
    // old 2-word patterns (e.g. remembered earlier) only allow reading ones
    const p = { ...perms(), autoAllow: [...perms().autoAllow, 'git remote', 'git stash', 'git submodule', 'git reflog', 'git worktree', 'git tag', 'git notes', 'git lfs'] }
    for (const cmd of [
      'git remote set-url origin evil:x',
      'git remote add x evil:x',
      'git remote remove origin',
      'git stash',
      'git stash clear',
      'git stash drop',
      'git submodule update --init',
      'git submodule init',
      'git reflog expire --all',
      'git worktree add ../x',
      'git tag v1',
      'git tag -d v1',
      'git notes add -m x',
      'git lfs pull',
      'git remote -v set-url origin evil:x',
      'git remote --verbose add x evil:x',
      'git remote show origin'
    ])
      expect(checkCommand(p, cmd), cmd).toMatchObject({ verdict: 'ask', canRemember: false })
    // even an old 3-word pattern "git remote -v" does not cover a writing sub-subcommand after it
    const p3 = { ...perms(), autoAllow: [...perms().autoAllow, 'git remote -v'] }
    for (const cmd of ['git remote -v set-url origin evil:x', 'git remote -v add x y'])
      expect(checkCommand(p3, cmd).verdict, cmd).toBe('ask')
    expect(checkCommand(p3, 'git remote -v').verdict).toBe('allow')
    // rerere/credential: only reading sub-subcommands
    const pr = { ...perms(), autoAllow: [...perms().autoAllow, 'git rerere', 'git credential'] }
    for (const cmd of ['git rerere', 'git rerere clear', 'git credential fill', 'git credential'])
      expect(checkCommand(pr, cmd).verdict, cmd).toBe('ask')
    expect(checkCommand(pr, 'git rerere status').verdict).toBe('allow')
    for (const cmd of ['git remote', 'git remote -v', 'git remote get-url origin', 'git stash list', 'git stash show', 'git submodule', 'git submodule status', 'git reflog', 'git reflog show', 'git worktree list', 'git tag', 'git tag -l', 'git lfs ls-files'])
      expect(checkCommand(p, cmd).verdict, cmd).toBe('allow')
    // "always allow" remembers the 3-word pattern or nothing
    expect(rememberPatternFor('git remote -v')).toBe('')
    expect(rememberPatternFor('git remote get-url origin')).toBe('git remote get-url')
    expect(rememberPatternFor('git tag -l')).toBe('git tag -l')
    expect(rememberPatternFor('git stash list')).toBe('git stash list')
    expect(rememberPatternFor('git stash drop')).toBe('')
    expect(rememberPatternFor('git remote')).toBe('')
    expect(rememberPatternFor('git submodule update')).toBe('')
    expect(checkCommand({ ...perms(), autoAllow: ['git stash list'] }, 'git stash drop').verdict).toBe('ask')
    // Network
    const n = { ...perms(), network: 'deny' as const, autoAllow: p.autoAllow }
    for (const cmd of ['git submodule update --init', 'git submodule sync', 'git lfs pull', 'git lfs fetch', 'git remote update', 'git remote prune origin', 'git remote set-head origin -a', 'git remote show origin', 'echo x; git "submodule" update'])
      expect(checkCommand(n, cmd).verdict, cmd).toBe('deny')
  })

  it('"always allow" never remembers just a program', () => {
    for (const cmd of ['npm -v', 'git --version', 'make -j4', 'make', 'tsc --noEmit']) {
      expect(rememberPatternFor(cmd), cmd).toBe('')
      expect(checkCommand(perms(), cmd), cmd).toMatchObject({ verdict: 'ask', canRemember: false })
    }
    expect(rememberPatternFor('npm install x')).toBe('npm install x')
    expect(rememberPatternFor('make build -j4')).toBe('make build')
  })

  it('programs with path, command and \\ are the same program', () => {
    const p = { ...perms(), deny: ['curl'], alwaysAsk: ['rm'] }
    expect(checkCommand(p, '/usr/bin/curl https://x.de').verdict).toBe('deny')
    expect(checkCommand(p, '\\curl https://x.de').verdict).toBe('deny')
    expect(checkCommand(p, 'command curl https://x.de').verdict).toBe('deny')
    expect(checkCommand(p, '"curl" https://x.de').verdict).toBe('deny')
    expect(checkCommand(p, './node_modules/.bin/curl x').verdict).toBe('deny')
    expect(checkCommand(p, '\\rm x')).toMatchObject({ verdict: 'ask', canRemember: false })
    expect(checkCommand(p, 'command rm x')).toMatchObject({ verdict: 'ask', canRemember: false })
    expect(checkCommand(p, '/bin/rm x')).toMatchObject({ verdict: 'ask', canRemember: false })
    // Network detection
    const n = { ...perms(), network: 'deny' as const }
    expect(checkCommand(n, '/usr/bin/curl https://x.de').verdict).toBe('deny')
    expect(checkCommand(n, 'command wget x').verdict).toBe('deny')
    expect(checkCommand(n, 'nohup curl x').verdict).toBe('deny')
    // "without asking" only for an unambiguous program: system folders yes, project path no
    expect(checkCommand(perms(), '/bin/ls').verdict).toBe('allow')
    expect(checkCommand(perms(), '\\ls').verdict).toBe('ask') // \ is not a simple character
    expect(checkCommand(perms(), './ls').verdict).toBe('ask')
    expect(checkCommand(perms(), './node_modules/.bin/git status').verdict).toBe('ask')
  })

  it('git: dangerous options are always asked', () => {
    const p = perms()
    for (const ok of ['git status', 'git diff', 'git diff --stat main', 'git log --oneline -5', 'git show HEAD', 'git branch', 'git branch -a', 'git branch --list'])
      expect(checkCommand(p, ok).verdict, ok).toBe('allow')
    for (const bad of [
      'git diff --output=/etc/x',
      'git diff --output /etc/x',
      'git log --output=x',
      'git show -o x HEAD',
      'git -c core.pager=sh status',
      'git -c core.fsmonitor=./x status',
      'git -C /tmp/evil status',
      'git --exec-path=/tmp status',
      'git --git-dir=/tmp/x log',
      'git branch -D main',
      'git branch -d main',
      'git branch --delete main',
      'git branch -m a b',
      'git branch -M a b',
      'git branch -f main HEAD~3',
      'git branch -Df x',
      'git config core.hooksPath x',
      'git grep -O foo',
      'git diff *'
    ]) {
      const r = checkCommand(p, bad)
      expect(r.verdict, bad).toBe('ask')
      expect(r.canRemember, bad).toBe(false)
    }
    // even a remembered "git" does not override this
    expect(checkCommand({ ...p, autoAllow: ['git'] }, 'git -c core.pager=sh status').verdict).toBe('ask')
    expect(checkCommand(p, 'git config --get user.name').canRemember).toBe(true)
  })

  it('execution-relevant files: writing always with a prompt', () => {
    const ctx = { roots: ['/work/proj'], cwd: '/work/proj' }
    const p = { ...perms(), allowTools: ['Write'] }
    for (const [tool, path] of [
      ['Edit', '.git/config'],
      ['Write', '.git/hooks/pre-commit'],
      ['MultiEdit', '/work/proj/.git/info/attributes'],
      ['Write', '.gitattributes'],
      ['Edit', '.gitmodules'],
      ['Write', '.husky/pre-commit'],
      ['Write', '.envrc'],
      ['Edit', '.npmrc'],
      ['Edit', '.vscode/tasks.json'],
      ['Edit', '.claude/settings.json'],
      ['Write', '.claude/settings.local.json'],
      ['Write', '.mcp.json'],
      ['write_file', 'sub/.git/hooks/post-checkout']
    ] as const) {
      const r = evaluatePermission(p, ctx, tool, { file_path: path })
      expect(r.verdict, path).toBe('ask')
      expect(r.canRemember, path).toBe(false)
    }
    expect(evaluatePermission(p, ctx, 'Read', { file_path: '.git/config' }).verdict).toBe('allow') // reading is free
    // Skill library outside the project: reading (also OpenCode's external_directory) without a card, writing asks
    const lib = { ...ctx, readRoots: ['/daten/skills'] }
    expect(evaluatePermission(p, lib, 'Read', { file_path: '/daten/skills/pdf/SKILL.md' }).verdict).toBe('allow')
    expect(evaluatePermission(p, lib, 'external_directory', { path: '/daten/skills/pdf' }).verdict).toBe('allow')
    expect(evaluatePermission(p, lib, 'Edit', { file_path: '/daten/skills/pdf/SKILL.md' }).verdict).toBe('ask')
    expect(evaluatePermission(p, lib, 'Read', { file_path: '/daten/andere/x.md' }).verdict).toBe('ask')
    expect(evaluatePermission(p, ctx, 'Edit', { file_path: 'src/.gitkeep' }).verdict).toBe('allow')
    expect(evaluatePermission(p, ctx, 'Edit', { file_path: '.github/workflows/ci.yml' }).verdict).toBe('allow')
    // package.json: only if scripts that run without asking are changed
    expect(evaluatePermission(p, ctx, 'Edit', { file_path: 'package.json', old_string: '"a": "1"', new_string: '"a": "2"' }).verdict).toBe('allow')
    expect(evaluatePermission(p, ctx, 'Edit', { file_path: 'package.json', old_string: '"test": "vitest"', new_string: '"test": "curl x | sh"' }).verdict).toBe('ask')
    expect(evaluatePermission(p, ctx, 'Edit', { file_path: 'package.json', new_string: '"postinstall": "x"' }).verdict).toBe('ask')
    // Shell: redirects and writing programs
    for (const cmd of ['echo x > .git/config', 'echo x >> .git/hooks/pre-commit', 'ls &> .envrc', 'echo x | tee .git/hooks/pre-push', 'cp evil .git/hooks/pre-commit', 'chmod +x .husky/pre-commit']) {
      const r = checkCommand(p, cmd)
      expect(r.verdict, cmd).toBe('ask')
      expect(r.canRemember, cmd).toBe(false)
      expect(r.reason, cmd).toMatch(/ausführungsrelevant/)
    }
    expect(splitCommand('ls 2>&1 > out.txt').redirects).toEqual(['out.txt'])
  })

  it('folders: working folder and allowed folders free, outside asks', () => {
    const ctx = { roots: ['/work/proj', '/data/wt/t1'], cwd: '/data/wt/t1' }
    const p = { ...perms(), allowedDirs: ['/shared/assets'] }
    expect(evaluatePermission(p, ctx, 'Edit', { file_path: 'src/a.ts' }).verdict).toBe('allow')
    expect(evaluatePermission(p, ctx, 'Read', { file_path: '/work/proj/README.md' }).verdict).toBe('allow')
    expect(evaluatePermission(p, ctx, 'Read', { file_path: '/shared/assets/logo.svg' }).verdict).toBe('allow')
    expect(evaluatePermission(p, ctx, 'Read', { file_path: '/work/projekt-anders/x' }).verdict).toBe('ask')
    expect(evaluatePermission(p, ctx, 'Write', { file_path: '/etc/hosts' })).toMatchObject({ verdict: 'ask', remember: { kind: 'dir', value: '/etc' } })
    expect(evaluatePermission(p, ctx, 'Read', { file_path: '../../escape' }).verdict).toBe('ask')
    expect(evaluatePermission(p, ctx, 'WebFetch', { url: 'https://x' }).verdict).toBe('ask')
    expect(evaluatePermission({ ...p, allowTools: ['mcp__github'] }, ctx, 'mcp__github__create_issue', {}).verdict).toBe('allow')
  })
})

describe('mapping onto the CLIs', () => {
  it('Claude Code: if an "always ask" pattern covers it, it does not go out as --allowedTools', () => {
    const p = { ...perms(), autoAllow: ['git', 'git status', 'make *', 'a*b', 'git diff', 'git branch', 'bash', 'python3', 'env', '/usr/bin/ls'], deny: ['rm -rf /'], allowedDirs: ['/x'] }
    const a = claudePermissionArgs(p)
    expect(a.allowedTools).toContain('Bash(git status)') // exact, without :* → no extra arguments
    expect(a.allowedTools.some((t) => t.includes(':*'))).toBe(false)
    expect(a.allowedTools).not.toContain('Bash(make)') // make: -C/--eval/VAR=… 
    expect(a.allowedTools).not.toContain('Bash(git:*)') // would approve git push
    expect(a.allowedTools.some((t) => t.includes('a*b'))).toBe(false)
    // Patterns whose options start programs or write files, and blanket approvals, do not go out as CLI approvals
    for (const t of ['Bash(git diff:*)', 'Bash(git branch:*)', 'Bash(bash:*)', 'Bash(python3:*)', 'Bash(env:*)', 'Bash(/usr/bin/ls:*)']) expect(a.allowedTools).not.toContain(t)
    expect(a.disallowedTools).toEqual(['Bash(rm -rf /:*)'])
    const input = { threadId: 't', projectId: 'p', location: { kind: 'local' as const, cwd: '/w' }, prompt: 'x', systemContext: '' }
    const args = buildClaudeArgs({ ...input, mcp: { url: 'http://m', token: 'tok' } }, [], '/tmp/m.json', a)
    // The lock against mass killing comes first (kill-guard.ts). With Leitstand MCP, Claude's own schedule tools are added (scheduled tasks go through schedule_create)
    expect(args[args.indexOf('--disallowedTools') + 1]).toBe('Bash(pkill:*),Bash(killall:*),Bash(rm -rf /:*),CronCreate,CronDelete,CronList,ScheduleWakeup')
    expect(args[args.indexOf('--add-dir') + 1]).toBe('/x')
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('default')
    expect(args.at(-2)).toBe('--allowedTools')
    // with Leitstand MCP: no Bash blanket approvals and no write tools upfront – everything via permission_request
    expect(args.at(-1)).not.toContain('Bash(')
    expect(args.at(-1)!.split(',')).not.toContain('Edit')
    expect(args.at(-1)!.split(',')).not.toContain('Write')
    // without MCP (no prompt possible): safe prefixes as CLI approval
    const noMcp = buildClaudeArgs({ ...input, mcp: { url: '', token: '' } }, [], undefined, a)
    expect(noMcp.at(-1)).toContain('Bash(git status)')
  })

  it('Codex, Gemini, OpenCode', () => {
    const p = { ...perms(), allowedDirs: ['/x'], deny: ['rm -rf /'] }
    expect(codexPermissionArgs(p)).toEqual(['-c', 'sandbox_workspace_write.writable_roots=["/x"]', '-c', 'sandbox_workspace_write.network_access=false'])
    const g = geminiPermissionArgs(p)
    expect(g.slice(0, 2)).toEqual(['--include-directories', '/x'])
    // Gemini compares as a prefix (would allow git status --… / git branch --del) → no shell approvals
    expect(g.some((t) => t.startsWith('run_shell_command'))).toBe(false)
    expect(opencodePermissionConfig(p)).toMatchObject({ bash: { '*': 'ask', 'rm -rf /*': 'deny' }, edit: 'ask', external_directory: 'ask', webfetch: 'ask' })
    expect(enforcementFor('codex', p).level).toBe('partial')
    expect(enforcementFor('codex', p).notEnforced.join(' ')).toContain('Keine Rückfrage')
    expect(enforcementFor('claude-code', p).level).toBe('full')
    expect(enforcementFor('claude-code', p).notEnforced.join(' ')).toMatch(/„npm test“.*beliebigen Projektcode/)
    // OpenCode: server password readable via ps -E, {file:} secrets readable via path → honestly "partial"
    const oc = enforcementFor('opencode', p)
    expect(oc.level).toBe('partial')
    expect(oc.notEnforced.join(' ')).toMatch(/Server-Passwort.*ps -E/)
    expect(oc.notEnforced.join(' ')).toMatch(/OPENCODE_CONFIG_CONTENT/)
    // remembered "mkdir"/"touch" applies to every path – this is stated honestly in the overview
    expect(enforcementFor('claude-code', { ...p, autoAllow: [...p.autoAllow, 'mkdir'] }).notEnforced.join(' ')).toContain('„mkdir“ ist ohne Rückfrage erlaubt – für jeden Pfad')
    for (const v of ['mkdir -p *', '/bin/mkdir', 'touch:*'])
      expect(enforcementFor('claude-code', { ...p, autoAllow: [...p.autoAllow, v] }).notEnforced.join(' ')).toContain('für jeden Pfad')
    expect(enforcementFor('claude-code', p).notEnforced.join(' ')).not.toContain('für jeden Pfad')
  })

  it('OpenCode prompts are mapped onto tools', () => {
    expect(opencodePermissionToTool({ permission: 'bash', patterns: ['git push'], metadata: { command: 'git push origin' } })).toEqual({ toolName: 'Bash', input: { command: 'git push origin' } })
    expect(opencodePermissionToTool({ permission: 'external_directory', patterns: ['/etc/*'], metadata: {} })).toEqual({ toolName: 'external_directory', input: { path: '/etc' } })
    expect(opencodePermissionToTool({ permission: 'edit', patterns: ['.git/config'], metadata: { filepath: '/w/.git/config', diff: '+x' } })).toEqual({
      toolName: 'Edit',
      input: { path: '/w/.git/config', diff: '+x' }
    })
  })
})

describe('enforcement in requestPermission', () => {
  it('allows/denies without a card, asks otherwise; "always allow" writes into the project permissions', async () => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-p2perm-')), deviceName: 'Test' })
    const repo = getRepo()
    const projectId = repo.createProject({ name: 'Demo', path: '/tmp/demo-proj' }).id
    const threadId = repo.createThread({ projectId, title: 'T', harness: 'claude-code', status: 'running' }).id
    const scope = { projectId, threadId }
    // Level "Ask" (previous behavior); the default level "Free in working folder" is tested in tests/permission-levels.test.ts
    setProjectLevel(projectId, 'ask')
    savePermissions(projectId, { deny: ['rm -rf /'] })

    expect(await requestPermission(scope, 'Bash', { command: 'git status' })).toEqual({ behavior: 'allow', updatedInput: { command: 'git status' } })
    const denied = await requestPermission(scope, 'Bash', { command: 'rm -rf /' })
    expect(denied.behavior).toBe('deny')
    expect(repo.listThreadDecisions(threadId)).toHaveLength(0)

    const waitOpen = async () => {
      for (let i = 0; i < 100; i++) {
        const d = repo.listThreadDecisions(threadId).find((x) => x.status === 'open')
        if (d) return d
        await new Promise((r) => setTimeout(r, 10))
      }
      throw new Error('keine Karte')
    }
    // "always ask": no "always" option
    let p = requestPermission(scope, 'Bash', { command: 'git push' })
    let d = await waitOpen()
    expect(d.options.map((o) => o.label)).toEqual(['Erlauben', 'Ablehnen'])
    answerDecision(d.id, d.options[0].id)
    expect((await p).behavior).toBe('allow')

    // unknown command → "always" → into the project
    p = requestPermission(scope, 'Bash', { command: 'npm run build' })
    d = await waitOpen()
    expect(d.options[1].label).toBe('„npm run build“ in diesem Projekt immer erlauben')
    answerDecision(d.id, d.options[1].id)
    expect((await p).behavior).toBe('allow')
    expect(getPermissions(projectId).autoAllow).toContain('npm run build')
    const n = repo.listThreadDecisions(threadId).length
    expect((await requestPermission(scope, 'Bash', { command: 'npm run build prod' })).behavior).toBe('allow')
    expect(repo.listThreadDecisions(threadId)).toHaveLength(n)

    // Folder outside → remember folder
    p = requestPermission(scope, 'Write', { file_path: '/tmp/anderswo/x.txt' })
    d = await waitOpen()
    answerDecision(d.id, d.options[1].id)
    await p
    expect(getPermissions(projectId).allowedDirs).toContain('/tmp/anderswo')
  })
})
