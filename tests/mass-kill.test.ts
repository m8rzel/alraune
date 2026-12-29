// The lock against ending processes by name, pattern or en masse. Only strings are checked here, nothing is executed.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { massKillKind } from '../src/main/permissions/mass-kill'

const dir = mkdtempSync(join(tmpdir(), 'alraune-mass-kill-'))
const file = (name: string, text: string): string => (writeFileSync(join(dir, name), text), name)
file('stop.sh', '#!/bin/sh\nset -e\ncleanup() {\n  pkill -f vite\n}\ntrap cleanup EXIT\n')
file('outer.sh', '#!/bin/bash\nsh ./stop.sh\n')
file('notes.md', 'pkill -f x\n')
file('fine.sh', '#!/bin/sh\n# never use pkill here\nnode server.js &\nP=$!\necho "no killall"\nkill "$P"\n')
file('k.py', 'import subprocess\nsubprocess.run(["pkill", "-f", "vite"])\n')
file('package.json', JSON.stringify({ scripts: { stop: 'pkill -f vite', build: 'vite build' } }))

describe('blocked', () => {
  it.each([
    // The two commands that ended Alraune, all runs and many of the user's programs on 2026-12-29
    ['10:48', 'pkill -f "thr_w6hccqvqx7ey.*next build"; pkill -f "next build" -u $(id -u) -g 0 2>/dev/null; bash /tmp/deck-run.sh'],
    ['11:28', 'pkill -f "thr_t0q2vtill0pf.*next build"; pkill -f "next build" -u $USER -n 2>/dev/null; cd apps/web && python3 - <<\'E\'\nprint(1)\nE'],
    ['plain', 'killall node'],
    ['path', '/usr/bin/pkill vite'],
    ['backslash', '\\pkill vite'],
    ['quotes', 'p"kil"l vite'],
    ['sudo', 'sudo -n pkill vite'],
    ['env', 'env FOO=1 /usr/bin/killall -9 node'],
    ['wrappers', 'nohup nice -n 5 timeout 5 pkill vite'],
    ['command', 'command pkill vite || true'],
    ['chain', 'cd x && npm test; sleep 1 & pkill vite'],
    ['new line', 'echo a\npkill vite'],
    ['subshell', '(sleep 1; pkill vite)'],
    ['group', '{ pkill vite; }'],
    ['if', 'if pgrep vite; then pkill vite; fi'],
    ['loop', 'for a in 1 2; do pkill vite; done'],
    ['substitution', 'echo $(pkill vite)'],
    ['backticks', 'echo `pkill vite`'],
    ['sh -c', 'sh -c "pkill vite"'],
    ['bash -lc nested', `bash -lc 'zsh -c "killall node"'`],
    ['eval', 'eval "pkill vite"'],
    ['xargs', 'echo vite | xargs pkill -f'],
    ['xargs sh', `echo vite | xargs -I{} sh -c 'pkill {}'`],
    ['find -exec', 'find . -name x -exec pkill vite \\;'],
    ['echo | sh', 'echo "pkill vite" | sh'],
    ['here string', 'bash <<< "pkill vite"'],
    ['heredoc shell', 'bash <<EOF\npkill vite\nEOF'],
    ['variable program', 'K=pkill; $K vite'],
    ['function', 'stop() { pkill vite; }; stop'],
    ['trap', "trap 'pkill vite' EXIT; sleep 1"],
    ['ssh', 'ssh host "pkill -f node"'],
    ['tmux', 'tmux new -d "pkill vite"'],
    ['busybox', 'busybox pkill vite'],
    ['script', 'bash stop.sh'],
    ['script direct', './stop.sh'],
    ['script in script', 'bash outer.sh'],
    ['source', '. ./stop.sh'],
    ['script written in the same command', "cat > new.sh <<'E'\npkill vite\nE\nbash new.sh"],
    ['npm script', 'npm run stop'],
    ['python -c', `python3 -c 'import os; os.system("pkill vite")'`],
    ['python heredoc', 'python3 - <<E\nimport subprocess\nsubprocess.run(["killall","node"])\nE'],
    ['python file', 'python3 k.py'],
    ['node -e', `node -e "require('child_process').execSync('pkill vite')"`],
    ['node all', 'node -e "process.kill(-1)"'],
    ['kill -1', 'kill -9 -1'],
    ['kill -- -1', 'kill -- -1'],
    ['kill -TERM -1', 'kill -TERM -1'],
    ['kill -s', 'kill -s KILL -1'],
    ['kill 0', 'kill 0'],
    ['kill -9 0', '/bin/kill -9 0'],
    ['kill group', 'kill -- -$PGID'],
    ['kill group number', 'kill -9 -4711'],
    ['kill $(pgrep)', 'kill $(pgrep -f vite)'],
    ['kill quoted', 'kill -9 "$(pgrep vite)"'],
    ['kill pidof', 'kill `pidof node`'],
    ['pgrep | xargs', 'pgrep -f vite | xargs kill -9'],
    ['pgrep | xargs -I', 'pgrep vite | xargs -I{} kill {}'],
    ['ps | grep | xargs', "ps aux | grep vite | grep -v grep | awk '{print $2}' | xargs kill"],
    ['kill $(ps)', "kill $(ps ax | grep '[v]ite' | awk '{print $1}')"],
    ['variable', 'P=$(pgrep vite); sleep 1; kill $P'],
    ['for', 'for p in $(pgrep vite); do kill -9 $p; done'],
    ['while read', 'pgrep vite | while read p; do kill "$p"; done'],
    ['port with clients', 'lsof -ti :3000 | xargs kill -9'],
    ['fuser', 'fuser -k 3000/tcp'],
    ['taskkill', 'taskkill /F /IM node.exe'],
    ['taskkill git bash', 'taskkill.exe //IM node.exe //F'],
    ['taskkill cmd', 'cmd /c "taskkill /IM node.exe"'],
    ['ssh heredoc', "ssh h <<'E'\npkill node\nE"],
    ['ssh heredoc kill -1', "ssh -p 22 h <<'E'\nkill -9 -1\nE"],
    ['ssh words', 'ssh -i key host pkill -f node'],
    ['echo found', 'P=$(pgrep vite); echo "$P" | xargs kill -9'],
    ['echo substitution', 'echo "$(pgrep vite)" | xargs kill'],
    ['array', 'P=($(pgrep vite)); kill "${P[@]}"'],
    ['via file', 'pgrep vite > p.txt; xargs kill < p.txt'],
    ['via file and cat', 'pgrep vite > /tmp/p; kill $(cat /tmp/p)'],
    ['awk prints kill', `ps aux | awk '/x/{print "kill -9 " $2}' | sh`],
    ['awk system', `ps aux | grep x | awk '{system("kill " $2)}'`],
    ['command in a variable', 'CMD="pkill -f vite"; $CMD'],
    ['eval variable', 'CMD="pkill -f vite"; eval "$CMD"'],
    ['bash -c variable', 'CMD="pkill -f vite"; bash -c "$CMD"'],
    ['npm in another folder', `npm --prefix ${dir} run stop`],
    ['script with environment', 'PORT=3000 ./stop.sh'],
    ['trap kill 0', 'trap "kill 0" EXIT; vite & wait'],
    ['killpg', 'python3 -c "import os; os.killpg(0, 9)"'],
    ['python chain', `python3 -c 'import os; os.system("cd x; pkill vite")'`],
    ['unquoted heredoc runs $()', 'cat > x <<E\n$(pkill vite)\nE'],
    ['apostrophe in a comment', '# don\'t keep old builds\npkill -f "next build" -u $(id -u) -g 0'],
    ['apostrophe in a comment behind a command', "cd x # let's go\nkill -9 -1"],
    ['several lines in quotes', 'bash -lc \'cd apps/web\npkill -f "next build" -u $USER -n\''],
    ['several lines via ssh', "ssh h 'cd x\npkill y'"],
    ['several lines in a variable', 'C="cd x\npkill y"; bash -c "$C"'],
    ['heredoc with redirect', 'bash <<EOF 2>&1\npkill x\nEOF'],
    ['heredoc into a file', 'bash > out.txt <<EOF\npkill x\nEOF'],
    ['ssh heredoc with redirect', 'ssh h <<EOF 2>&1\npkill x\nEOF'],
    ['bash -s', "bash -s arg <<'EOF'\npkill x\nEOF"],
    ['heredoc inside quotes', "bash -lc 'bash <<EOF\npkill x\nEOF\n'"],
    ['bash -c with cat', 'bash -c "$(cat <<\'EOF\'\npkill -f x\nEOF\n)"'],
    ['cat piped inside $()', 'X=$(cat <<E | sh\npkill x\nE\n)'],
    ['python file written in the same command', "cat > a.py <<'E'\nimport os\nos.system('pkill x')\nE\npython3 a.py"],
    ['ssh --', "ssh h -- 'pkill y'"],
    ['ssh sudo bash -s', "ssh h sudo bash -s <<'E'\npkill y\nE"],
    ['Stop-Process', 'powershell -Command "Stop-Process -Name node"']
  ])('%s', (_n, cmd) => {
    expect(massKillKind(cmd, dir)).not.toBeNull()
  })
})

describe('allowed', () => {
  it.each([
    ['one process', 'kill 4711'],
    ['with signal', 'kill -9 4711 4712'],
    ['SIGHUP to one process', 'kill -1 4711'],
    ['signal name', 'kill -s TERM "$PID"'],
    ['own child', 'node server.js & P=$!; sleep 1; kill $P'],
    ['last child', 'sleep 9 & kill $!'],
    ['job', 'kill %1'],
    ['pid file', 'kill $(cat server.pid)'],
    ['pid file xargs', 'cat server.pid | xargs kill'],
    ['does it exist', 'kill -0 $P'],
    ['list signals', 'kill -l'],
    ['children of a known process', 'kill $(pgrep -P $P)'],
    ['listening server on a port', 'kill $(lsof -tiTCP:3000 -sTCP:LISTEN)'],
    ['check, then kill', 'ps -p $P -o command= && kill $P'],
    ['look around, then kill own', 'pgrep -fl vite; ps aux | grep vite; kill 4711'],
    ['search only', 'pgrep -f vite'],
    ['grep', 'grep -rn "pkill" src'],
    ['grep alternatives', "rg -n 'pkill|killall' . | head"],
    ['grep unquoted', 'git grep -n pkill -- src'],
    ['commit title', 'git commit -m "Block pkill and killall; kill -1 too"'],
    ['commit heredoc', "git commit -F - <<'E'\nBlock pkill\n\npkill -f x hit everything\nE"],
    ['commit substitution', `git commit -m "$(cat <<'E'\npkill -f x hit everything\nE\n)"`],
    ['echo', 'echo "never run pkill -f x"'],
    ['echo to file', 'echo "pkill x" > notes.md'],
    ['writing a file', "cat > notes.md <<'E'\npkill -f vite\nE"],
    ['man', 'man pkill'],
    ['which', 'which pkill; command -v killall; type pkill'],
    ['comment', 'ls # pkill x'],
    ['name in a path', 'cat docs/pkill.md && ls killall/'],
    ['sed', "sed -i '' 's/pkill/kill/' a.sh"],
    ['test run', 'npx vitest run tests/mass-kill.test.ts -t pkill'],
    ['harmless script', 'bash fine.sh'],
    ['npm build', 'npm run build'],
    ['python text', `python3 -c 'print("pkill".upper())'`],
    ['python regex', `python3 - <<'E'\nimport re\nprint(re.search(r'\\b(kill|pkill|killall)\\b', "x"))\nE`],
    ['docker', 'docker kill $(docker ps -q --filter name=x)'],
    ['docker exec', 'docker compose exec app ls'],
    ['taskkill pid', 'taskkill /PID 4711 /F'],
    ['PR text', 'gh pr create --title "No more pkill" --body "killall is blocked"'],
    ['xargs with signal', 'cat server.pid | xargs kill -9'],
    ['xargs with signal, listening', 'lsof -tiTCP:3000 -sTCP:LISTEN | xargs kill -9'],
    ['own jobs', 'jobs -p | xargs kill -9'],
    ['find with signal', "find . -name '*.pid' -exec kill -9 {} \\;"],
    ['skill', 'npx skill add foo/bar; npx eslint src/skill; tmux new -d -s skill'],
    ['ssh grep', 'ssh host grep pkill /var/log/x; ssh host which pkill'],
    ['test filter', 'npx jest pkill'],
    ['notes, then something else', "cat > notes.md <<'EOF'\npkill -f vite\nEOF\ntime npm test; sudo ls; node build.js; echo \"$(date)\"; ./gradlew build"],
    ['commit text with date', 'git commit -m "$(cat <<EOF\npkill was the cause $(date)\nEOF\n)"'],
    ['words in code', `node -e "const run=1; console.log('pkill x')"`],
    ['python writes docs', "python3 - <<'E'\n# pkill x\nopen('a','w').write('use `pkill -f x` never')\nE"],
    ['other end marks', "git commit -F - <<\\EOF\npkill x\nEOF\ngit commit -F - <<'END MSG'\npkill x\nEND MSG"],
    ['script and notes', "cat > a.sh <<'E'\necho hi\nE\ncat > README.md <<'E'\npkill x\nE\nbash a.sh"],
    ['comment with the word', "npm test # don't pkill x\nls"],
    ['commit text of several lines', 'git commit -m "Fix\n\npkill -f x hit everything\nkill 0 too"'],
    ['js file with the word written in the same command', "cat > a.cjs <<'E'\nconst c = [`pkill x`]\nE\nnode a.cjs"],
    ['notes file is no script', '(./notes.md)'],
    ['text variable', 'MSG="pkill x"; echo "$MSG"'],
    ['arithmetic', 'echo $((1 << 2)); kill 4711']
  ])('%s', (_n, cmd) => {
    expect(massKillKind(cmd, dir)).toBeNull()
  })
  it('large input stays fast', () => {
    file('big.js', 'gps '.repeat(60_000))
    file('self.sh', '#!/bin/sh\n' + 'sh ./self.sh\n'.repeat(60))
    file('big.sh', '#!/bin/sh\n' + 'echo "a b" | grep x > /dev/null\n'.repeat(8_000))
    const t = Date.now()
    for (const c of ['node big.js', 'bash self.sh', 'bash big.sh', 'echo ' + '"x" '.repeat(50_000), 'echo ' + 'a'.repeat(300_000)]) expect(massKillKind(c, dir), c.slice(0, 20)).toBeNull()
    expect(Date.now() - t).toBeLessThan(5000)
  })
  it('odd input neither throws nor hangs', () => {
    for (const c of ['', '   ', '"', "'", '$(', '`', '<(', '((', 'kill', 'xargs', 'for', 'a'.repeat(50_000), 'constructor a', '$('.repeat(300)]) expect(massKillKind(c)).toBeNull()
  })
})
