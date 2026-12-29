// Recognizes commands that end processes by name, by pattern or en masse. They hit the user's programs and those of other
// threads: on macOS `pkill -f "next build" -u $(id -u) -g 0` takes "0" as another pattern and matches almost every process.
// A targeted kill with a process ID stays allowed. Pure check without side effects apart from reading script files;
// how the harnesses call it: kill-guard.ts. This is protection against accidents, not against someone hiding a command on purpose.
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, isAbsolute, join } from 'node:path'
import { analyzePart, lexWords, resolveProgram, splitCommand } from './rules'

const BY_NAME = new Set(['pkill', 'killall', 'killall5'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish', 'ash', 'busybox', 'toybox'])
const CODE_RE = /^(python[0-9.]*|pypy[0-9.]*|node|nodejs|bun|deno|tsx|ts-node|ruby|perl[0-9.]*|php[0-9.]*|osascript|awk|gawk|pwsh|powershell)(\.exe)?$/i
/** Start another command; what follows them is searched for it. */
const RUNNERS = new Set(['tmux', 'screen', 'script', 'flock', 'at', 'batch', 'sandbox-exec', 'systemd-run', 'hyperfine', 'nodemon', 'watchexec', 'direnv', 'npx', 'uv', 'poetry', 'pipenv', 'ssh', 'trap', 'parallel', 'cmd', 'cmd.exe', 'coproc', 'function'])
const MAX_SCRIPT = 512 * 1024
const MAX_DEPTH = 6

export type MassKillKind = 'name' | 'group' | 'search'

interface Ctx {
  cwd: string | null
  depth: number
  /** May script files and package.json be read? Not for commands that run on another machine. */
  files: boolean
  /** Literal values of variables set in the same command (K=pkill; $K …) */
  vars: Map<string, string>
  /** Variables and files holding the result of a process search */
  found: Set<string>
  /** Scripts already read (each only once, limited in total) */
  seen: Set<string>
}

/** Line break inside quotes; otherwise the parser in rules.ts turns it into a space and `bash -c '…'` would lose its lines. */
const NL = '\uE000'
const lines = (s: string): string => s.replaceAll(NL, '\n')
/** Does a comment start here? */
const isComment = (s: string, i: number): boolean => s[i] === '#' && (i === 0 || /[\s;&|()]/.test(s[i - 1]))
const lineEnd = (s: string, i: number): number => (s.indexOf('\n', i) < 0 ? s.length : s.indexOf('\n', i))

/** Drops comments (an apostrophe there opens no quote) and replaces $(…), `…`, <(…) and >(…) with $__sN, so that a word stays one word. Nothing is substituted in '…'. */
export function maskSubstitutions(cmd: string): { text: string; subs: string[] } {
  const subs: string[] = []
  let text = ''
  let q: '"' | "'" | null = null
  const put = (inner: string): void => {
    text += `$__s${subs.length}`
    subs.push(inner)
  }
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (c === '\n' && q) {
      text += NL
    } else if (q === "'") {
      if (c === "'") q = null
      text += c
    } else if (!q && isComment(cmd, i)) {
      i = lineEnd(cmd, i) - 1
    } else if (c === '\\') {
      text += c + (cmd[++i] ?? '')
    } else if (c === "'" && !q) {
      q = "'"
      text += c
    } else if (c === '"') {
      q = q ? null : '"'
      text += c
    } else if (c === '`') {
      let inner = ''
      for (i++; i < cmd.length && cmd[i] !== '`'; i++) inner += cmd[i] === '\\' && i + 1 < cmd.length ? cmd[++i] : cmd[i]
      put(inner)
    } else if (cmd[i + 1] === '(' && (c === '$' || (!q && (c === '<' || c === '>')))) {
      let depth = 0
      let iq: string | null = null
      let j = i + 1
      for (; j < cmd.length; j++) {
        const d = cmd[j]
        if (iq) {
          if (d === iq) iq = null
          else if (d === '\\' && iq === '"') j++
        } else if (d === '\\') j++
        else if (isComment(cmd, j)) j = lineEnd(cmd, j) - 1
        else if (d === '"' || d === "'") iq = d
        else if (d === '(') depth++
        else if (d === ')' && --depth === 0) break
      }
      if (c !== '$') text += ' '
      put(cmd.slice(i + 2, j))
      i = j
    } else text += c
  }
  return { text, subs }
}

/** Takes out the texts of heredocs; <<__hN remains, so that it is clear which command reads which text. */
export function takeHeredocs(cmd: string): { command: string; bodies: string[]; subs: string[] } {
  const bodies: string[] = []
  const subs: string[] = []
  const rows = cmd.split('\n')
  const out: string[] = []
  for (let i = 0; i < rows.length; i++) {
    let next = i + 1
    out.push(
      rows[i].replace(/(^|[^<])<<(-?)[ \t]*(?:(['"])([^'"\n]+)\3|(\\?)([A-Za-z_][\w.-]*))(?!<)/g, (all, before: string, dash: string, q1: string | undefined, end1: string | undefined, q2: string, end2: string) => {
        const quote = q1 || q2
        const end = end1 ?? end2
        const stop = rows.findIndex((l, k) => k >= next && (dash ? l.trim() : l) === end)
        if (stop < 0) return all
        const body = rows.slice(next, stop).join('\n')
        // Unquoted: the shell runs $(…) in the text
        if (!quote) subs.push(...maskSubstitutions(body.replace(/['"]/g, '')).subs)
        next = stop + 1
        return `${before} <<__h${bodies.push(body) - 1} `
      })
    )
    i = next - 1
  }
  return { command: out.join('\n'), bodies, subs }
}

/** Does this program list processes that were not started here (by name, pattern, port or simply all)? */
function searches(tokens: string[]): boolean {
  const name = tokens[0]
  const args = tokens.slice(1)
  if (name === 'pidof' || name === 'top') return true
  // pgrep -P <pid> without a pattern: children of a known process
  if (name === 'pgrep') {
    let parentOnly = false
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-P' || args[i] === '--parent') {
        parentOnly = !!args[i + 1]
        i++
      } else if (/^-P.+|^--parent=/.test(args[i])) parentOnly = true
      else if (!/^-[lad]+$/.test(args[i])) return true
    }
    return !parentOnly
  }
  if (name === 'ps') return !args.some((a) => /^-?[a-zA-Z]*p(\d|\$|$)|^-?-(pid|ppid)|^\d+$/.test(a) && !/^-?a/.test(a))
  // Without LISTEN also everyone connected to the port, e.g. the user's browser
  if (name === 'lsof') return !args.some((a) => /LISTEN/i.test(a))
  if (/^(tasklist|get-process|gps)(\.exe)?$/.test(name)) return true
  return false
}

const varsIn = (word: string): string[] => [...word.matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1])

/** Arguments of kill after the signal (more: xargs or find append the numbers, so a single -9 is the signal); null = only lists signals or checks for existence (signal 0). */
function killTargets(args: string[], more: boolean): string[] | null {
  let rest = args
  if (/^-(l|L|-list|-table|-help)$/.test(rest[0] ?? '')) return null
  if (/^(-s|-n|--signal)$/.test(rest[0] ?? '')) {
    if (rest[1] === '0') return null
    rest = rest.slice(2)
  } else if (/^-/.test(rest[0] ?? '') && rest[0] !== '--' && (more || rest.length > 1 || !/^-\d+$/.test(rest[0]))) {
    if (rest[0] === '-0') return null
    rest = rest.slice(1)
  }
  return rest[0] === '--' ? rest.slice(1) : rest
}

const CALL = String.raw`\b(?:system|popen\w*|exec\w*|spawn\w*|run|call|check_\w+|Popen|qx|shell_exec|passthru)`
const PROGRAM = String.raw`(?:(?:sudo|exec|nohup)\s+)?(?:/usr/bin/|/bin/)?(?:pkill|killall)(?=[\s"'\x60\\)])`
const CODE_NAME = new RegExp(
  [
    `${CALL}\\s{0,9}\\(\\s{0,99}\\[?\\s{0,99}[rbf]?["'\x60](?:[^"'\x60\\n]{0,300}[;&|]\\s{0,9})?${PROGRAM}`, // run(["pkill", …]), system("cd x; pkill …")
    `\\b(?:system|exec|do shell script)\\s{1,9}["'](?:[^"'\\n]{0,300}[;&|]\\s{0,9})?${PROGRAM}`, // Ruby, Perl, AppleScript
    `\\$\x60\\s{0,9}${PROGRAM}` // zx, Bun
  ].join('|')
)

/** Code in another language: a call that starts such a command or signals everything. The words alone do not count. */
function inCode(code: string, lang: string): MassKillKind | null {
  if (CODE_NAME.test(code) || (/^(ruby|perl|php)/.test(lang) && new RegExp(`\x60\\s{0,9}${PROGRAM}`).test(code))) return 'name'
  if (/\bkill(pg)?\s{0,9}\(\s{0,9}(-\s{0,9}1|0)\s{0,9}[,)]/.test(code)) return 'group'
  if (/^(pwsh|powershell)/.test(lang))
    for (const part of code.split(/[\n;]/)) {
      const stop = part.search(/\b(Stop-Process|spps|kill)\b/i)
      if (stop >= 0 && (/\s-(Name|ProcessName)\b/i.test(part.slice(stop)) || /\b(Get-Process|gps)\b/i.test(part.slice(0, stop)))) return 'name'
    }
  return null
}

/** Extensions of other languages → name for inCode */
const CODE_LANG = new Map(['.js', '.cjs', '.mjs', '.jsx', '.ts', '.mts', '.tsx', '.py', '.rb', '.pl', '.php', '.applescript', '.ps1', '.awk'].map((e) => [e, { '.rb': 'ruby', '.pl': 'perl', '.php': 'php', '.ps1': 'pwsh' }[e] ?? '']))

function readScript(path: string, cwd: string | null): { path: string; text: string; shell: boolean; lang: string } | null {
  const p = path.startsWith('~/') ? join(homedir(), path.slice(2)) : isAbsolute(path) ? path : cwd ? join(cwd, path) : null
  if (!p || /[$*?]/.test(p)) return null
  try {
    const st = statSync(p)
    if (!st.isFile() || st.size > MAX_SCRIPT) return null
    const head = Buffer.alloc(120)
    const fd = openSync(p, 'r')
    try {
      readSync(fd, head, 0, 120, 0)
    } finally {
      closeSync(fd)
    }
    if (head.includes(0) && st.size >= 120) return null // binary
    const first = head.toString('utf8').split('\n')[0]
    const shebang = first.startsWith('#!') ? first : ''
    const ext = extname(p).toLowerCase()
// Without a shebang only what is plausibly a script, not notes.md or data.json
    if (!shebang && !/^\.?(sh|bash|zsh|ksh|command|envrc|m?[jt]sx?|cjs|mts|py|rb|pl|php|applescript|ps1|awk)?$/.test(ext)) return null
        const shell = shebang ? /\b(ba|z|da|k)?sh\b/.test(shebang) : !CODE_LANG.has(ext)
    const lang = /\b(ruby|perl|php|pwsh|powershell)\b/.exec(shebang)?.[1] ?? CODE_LANG.get(ext) ?? ''
    return { path: p, text: readFileSync(p, 'utf8'), shell, lang }
  } catch {
    return null
  }
}

/** Commands of a package.json script (npm run x, pnpm -C dir x …) including pre and post */
function packageScript(tokens: string[], cwd: string | null): { cmd: string; cwd: string } | null {
  if (!/^(npm|pnpm|yarn|bun)$/.test(tokens[0]) || !cwd) return null
  let dir = cwd
  const words: string[] = []
  for (let i = 1; i < tokens.length; i++) {
    const m = /^(--prefix|--dir|--cwd|-C)(?:=(.+))?$/.exec(tokens[i])
    if (m) {
      const d = m[2] ?? tokens[++i] ?? ''
      dir = isAbsolute(d) ? d : join(dir, d)
    } else if (!tokens[i].startsWith('-')) words.push(tokens[i])
  }
  const name = /^(run|run-script)$/.test(words[0] ?? '') ? words[1] : words[0]
  if (!name) return null
  try {
    const all = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> }).scripts ?? {}
    const cmd = [`pre${name}`, name, `post${name}`].map((n) => all[n]).filter((c) => typeof c === 'string').join('\n')
    return cmd ? { cmd, cwd: dir } : null
  } catch {
    return null
  }
}

/** ssh [options] host [command]: the command, or null */
function sshCommand(args: string[]): string | null {
  let i = 0
  while (i < args.length && args[i].startsWith('-')) i += /^-[^-]*[BbcDEeFIiJLlmOoPpQRSWw]$/.test(args[i]) ? 2 : 1
  return args.slice(args[i + 1] === '--' ? i + 2 : i + 1).join(' ') || null
}

function walk(command: string, ctx: Ctx): MassKillKind | null {
  if (ctx.depth > MAX_DEPTH || !command.trim()) return null
  const deeper = (cmd: string, cwd = ctx.cwd): MassKillKind | null => walk(cmd, { ...ctx, cwd, depth: ctx.depth + 1 })
  const doc = takeHeredocs(lines(command))
  const { text, subs } = maskSubstitutions(doc.command)
  const subFinds = subs.map((s) => finds(s))
  /** For commands inside: put back the heredoc texts taken out here, and the text of "$(cat <<E …)" */
  const withDocs = (inner: string): string =>
    lines(inner)
      .replace(/\$__s(\d+)/g, (all, n: string) => {
        const m = /^\s*cat\s+<<__h(\d+)\s*$/.exec(subs[Number(n)] ?? '')
        return m ? (doc.bodies[Number(m[1])] ?? all) : all
      })
      .split('\n')
      .map((row) => {
        const ns = [...row.matchAll(/<<__h(\d+)/g)].map((m) => m[1])
        return [row.replace(/<<__h(\d+)/g, "<<'__E$1'"), ...ns.map((n) => `${doc.bodies[Number(n)] ?? ''}\n__E${n}`)].join('\n')
      })
      .join('\n')
  for (const s of [...subs.map(withDocs), ...doc.subs]) {
    const hit = deeper(s)
    if (hit) return hit
  }
  const { parts, piped } = splitCommand(text)
  const once = (key: string): boolean => !ctx.seen.has(key) && ctx.seen.size < 60 && !!ctx.seen.add(key)
  /** Does the word contain the result of a process search? */
  const isFound = (w: string): boolean => varsIn(w).some((v) => ctx.found.has(v) || (/^__s\d+$/.test(v) && (subFinds[Number(v.slice(3))] || [...ctx.found].some((f) => f.startsWith('>') && subs[Number(v.slice(3))]?.includes(f.slice(1))))))
  // P=($(pgrep …))
  for (const m of text.matchAll(/(?<!\w)([A-Za-z_]\w*)=\(([^()]{0,500})\)/g)) if (isFound(m[2])) ctx.found.add(m[1])
  // A process search feeds the current pipe
  let feed = false
  let printed: string | null = null
  let emitsKill = false
  for (let i = 0; i < parts.length; i++) {
    if (!piped[i]) {
      feed = false
      printed = null
      emitsKill = false
    }
    for (const m of parts[i].matchAll(/<\s*["']?([^\s"'&|;<>()]+)/g)) if (ctx.found.has('>' + m[1])) feed = true
    // $CMD with a literal command line from the same command
    const lead = /^\s*["']?\$\{?([A-Za-z_]\w*)\}?["']?(?=\s|$)/.exec(parts[i])
    const line = lead && ctx.vars.get(lead[1])
    if (line && /\s/.test(line)) {
      const hit = deeper(line + parts[i].slice(lead[0].length))
      if (hit) return hit
      continue
    }
    // $K with a literal value from the same command
    const part = parts[i].replace(/^(\s*(?:sudo\s+)?)\$\{?([A-Za-z_]\w*)\}?/, (all, pre: string, v: string) => (ctx.vars.has(v) ? pre + ctx.vars.get(v) : all)).replace(/^\s*[\w-]+\s*\(\)\s*\{?/, '')
    const words = lexWords(part).map((w) => lines(w.text))
    for (const w of words) {
      const m = /^([A-Za-z_]\w*)=(.*)$/s.exec(w)
      if (!m) {
        if (!/^(export|local|declare|readonly|typeset|then|do|else|if|\{)$/.test(w)) break
        continue
      }
      if (isFound(m[2])) ctx.found.add(m[1])
      else if (m[2]) ctx.found.delete(m[1]) // empty: maybe P=($(pgrep …)), see above
      if (!m[2].includes('$')) ctx.vars.set(m[1], m[2])
    }
    // for p in $(pgrep …) / pgrep … | while read p
    const loop = words[0] === 'for' ? words[1] : null
    if (loop && words.slice(3).some(isFound)) ctx.found.add(loop)
    const read = words.findIndex((w) => w === 'read' || w === 'mapfile' || w === 'readarray')
    if (read >= 0 && read <= 3 && (feed || subFinds.some(Boolean))) for (const w of words.slice(read + 1)) if (/^[A-Za-z_]\w*$/.test(w)) ctx.found.add(w)
    if (loop) continue

    const bodies = [...part.matchAll(/<<__h(\d+)/g)].map((m) => doc.bodies[Number(m[1])] ?? '')
    const a = analyzePart(part.replace(/"(?:[^"\\]|\\.)*"|'[^']*'|<<__h\d+/g, (m) => (m.startsWith('<<') ? '' : m)))
    const name = (a.tokens[0] ?? '').toLowerCase().replace(/\.exe$/, '')
    const args = a.tokens.slice(1).map(lines)
    // Without redirects: bash <<E 2>&1, sh > out.txt
    const plain = args.filter((x, k) => !/^\d*[<>]/.test(x) && !/^\d*(>>?|<)$/.test(args[k - 1] ?? ''))
    if (!name) continue
    if (name === 'cd' && args[0] && !args[0].includes('$')) ctx.cwd = args[0].startsWith('~') ? join(homedir(), args[0].slice(1)) : isAbsolute(args[0]) ? args[0] : ctx.cwd ? join(ctx.cwd, args[0]) : null

    const nameOf = (t: string): string => resolveProgram(t).name.replace(/\.exe$/, '')
    if (BY_NAME.has(name) || (/^(busybox|toybox)$/.test(name) && BY_NAME.has(nameOf(args[0] ?? '')))) {
      if (!/^(--help|--version|-V|-l)$/.test(args[0] ?? '')) return 'name'
      continue
    }
    if (name === 'taskkill' && args.some((x) => /^[/-]{1,2}(im|fi)$/i.test(x))) return 'name'
    if (/^(stop-process|spps)$/.test(name) && (feed || args.some((x) => /^-(name|processname)$/i.test(x)))) return 'name'
    if (name === 'fuser' && args.some((x) => /^-[a-z]*k|^--kill$/.test(x))) return 'search'
    if (name === 'kill') {
      const targets = killTargets(args, !!a.repeater)
      if (targets) {
        if (targets.some((t) => /^-/.test(t) || /^0+$/.test(t))) return 'group'
        if (targets.some(isFound) || (a.repeater && feed)) return 'search'
      }
      continue
    }

    // find -exec kill -9 {}: the parser drops the {}
    for (const n of name === 'find' ? a.nested.map((x) => `${x} {}`) : a.nested) {
      // The nested text may use the masked substitutions; their results count as in the outer command
      const hit = walk(withDocs(n), { ...ctx, depth: ctx.depth + 1 }) ?? (nestedFound(n, isFound) ? 'search' : null)
      if (hit) return hit
    }
    if (feed && a.repeater && a.nested.some((n) => /\bkill\b/.test(n))) return 'search'
    if (SHELLS.has(name)) {
      if (emitsKill) return 'search'
      if (!a.nested.length) {
        const file = plain.some((x) => /^-[a-z]*s$/.test(x)) ? undefined : plain.find((x) => !/^[-+]/.test(x))
        const here = /<<<\s*(.+)$/s.exec(part)
        const hit = file && !here ? script(file) : here ? deeper(lexWords(here[1])[0]?.text ?? '') : (bodies.map((b) => deeper(b)).find(Boolean) ?? (printed ? deeper(printed) : null))
        if (hit) return hit
      }
    } else if (name === 'source' || name === '.') {
      const hit = args[0] ? script(args[0]) : null
      if (hit) return hit
    } else if (CODE_RE.test(name)) {
      const file = args.find((x) => !x.startsWith('-') && /\.\w+$/.test(x) && !/\s/.test(x))
      const code = [...args.filter((x) => /\s|\(/.test(x)), ...bodies].join('\n')
      const hit = (feed && /\bsystem\s*\(\s*"kill\s/.test(code) ? 'search' : null) ?? inCode(code, name) ?? (file ? script(file) : null)
      if (hit) return hit
    } else if (name === 'ssh') {
      const cmd = withDocs(sshCommand(plain) ?? '') || null
      const hit = (cmd ? walk(cmd, { ...ctx, cwd: null, files: false, depth: ctx.depth + 1 }) : null) ?? (cmd && !/(^|[\s/])(ba|z|da|k)?sh(\s+-\S+)*\s*$/.test(cmd) ? null : (bodies.map((b) => walk(b, { ...ctx, cwd: null, files: false, depth: ctx.depth + 1 })).find(Boolean) ?? (printed ? deeper(printed) : null)))
      if (hit) return hit
    } else if (/^(npx|uv|poetry|pipenv)$/.test(name)) {
      const own = args.filter((x) => !x.startsWith('-') && !/^(run|exec)$/.test(x))
      if (BY_NAME.has(nameOf(own[0] ?? ''))) return 'name'
      for (let k = 0; k < args.length; k++) {
        // npx concurrently "pkill x"; not npx vitest -t "pkill x"
        const hit = /\s/.test(args[k]) && !args[k - 1]?.startsWith('-') ? deeper(args[k]) : null
        if (hit) return hit
      }
    } else if (!RUNNERS.has(name) && /[/]/.test(words.find((w) => nameOf(w) === name) ?? '')) {
      const hit = script(words.find((w) => nameOf(w) === name)!)
      if (hit) return hit
    } else if (RUNNERS.has(name) || a.opaque) {
      // Their own arguments first, the command somewhere after them
      for (let k = 0; k < args.length; k++) {
        const hit = /\s/.test(args[k]) ? deeper(args[k]) : RUNNERS.has(name) && k + 1 < args.length && BY_NAME.has(nameOf(args[k])) ? 'name' : null
        if (hit) return hit
      }
    }
    const pkg = ctx.files ? packageScript(a.tokens, ctx.cwd) : null
    if (pkg && once(`${pkg.cwd}\0${pkg.cmd}`)) {
      const hit = deeper(pkg.cmd, pkg.cwd)
      if (hit) return hit
    }
    if (searches(a.tokens)) feed = true
    // ps … | awk '{print "kill " $2}' | sh
    if (feed && /^(awk|gawk|mawk|sed|perl)$/.test(name) && args.some((x) => /\bkill\s/.test(x))) emitsKill = true
    if ((name === 'echo' || name === 'printf') && args.some(isFound)) feed = true
    if (feed) for (const m of parts[i].matchAll(/>\s*["']?([^\s"'&|;<>]+)/g)) if (m[1] !== '/dev/null') ctx.found.add('>' + m[1])
    printed = name === 'echo' || name === 'printf' ? args.filter((x) => !/^-[neE]+$/.test(x)).join(' ') : name === 'cat' && bodies.length ? bodies.join('\n') : null
  }
  return null

  function script(path: string): MassKillKind | null {
    const s = ctx.files ? readScript(path, ctx.cwd) : null
    // Written by the same command and therefore not there yet (or about to be replaced)
    const target = new RegExp(`(>|\\btee\\b[^;|&]*?)\\s*["']?[^\\s;|&"']*${(path.split('/').pop() ?? '').replace(/[^\w]/g, '\\$&')}(["'\\s]|$)`)
    const written = doc.command.split('\n').filter((row) => row.includes('<<__h') && target.test(row))
    const hit = written.flatMap((row) => [...row.matchAll(/<<__h(\d+)/g)].map((m) => {
      const body = doc.bodies[Number(m[1])] ?? ''
      const ext = extname(path).toLowerCase()
      return /^#!.*\b(ba|z|da|k)?sh\b/.test(body) || !CODE_LANG.has(ext) ? deeper(body) : inCode(body, CODE_LANG.get(ext)!)
    })).find(Boolean)
    if (hit || !s || !once(s.path)) return hit ?? null
    // Own variables and folder; the caller's do not apply inside
    return s.shell ? walk(s.text, { cwd: ctx.cwd, files: true, depth: ctx.depth + 2, vars: new Map(), found: new Set(), seen: ctx.seen }) : inCode(s.text, s.lang)
  }
}

const nestedFound = (n: string, isFound: (w: string) => boolean): boolean => {
  const w = lexWords(n).map((x) => x.text)
  const k = w.indexOf('kill')
  return k >= 0 && w.slice(k + 1).some(isFound)
}

/** Does the command output the result of a process search? */
function finds(cmd: string): boolean {
  const { text, subs } = maskSubstitutions(takeHeredocs(cmd).command)
  return subs.some(finds) || splitCommand(text).parts.some((p) => searches(analyzePart(p).tokens))
}

/** Why a shell command must not run, or null. */
export function massKillKind(command: string, cwd: string | null = null, files = true): MassKillKind | null {
  try {
    return walk(command, { cwd, files, depth: 0, vars: new Map(), found: new Set(), seen: new Set() })
  } catch (err) {
    // An unexpected construct must neither stop all work nor let the obvious case through
    console.warn('[guard] Command not analyzable:', (err as Error).message)
    return /(^|[\s;&|(/])(pkill|killall)\s/.test(command) ? 'name' : null
  }
}
