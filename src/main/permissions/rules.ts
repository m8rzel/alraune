// Permission matching per project – purely functional, without DB (testable).
// Order per shell subcommand: rejected → always ask → nested commands → network "reject" →
// always ask on principle (interpreters, wrappers, dangerous options) → without asking → network rule → otherwise ask.
// Folders: project and thread work folders and the allowed folders are free, outside is asked.
// Execution-relevant files (.git/, hooks, .envrc …) are always asked when writing.
import { basename, dirname, isAbsolute, normalize, resolve, sep } from 'node:path'
import type { NetworkPolicy, PermissionCheck, PermissionVerdict, ProjectPermissions } from '@shared/api/phase2'
import { connectorPolicy, splitMcpToolName } from '@shared/connector-policy'
import { PRODUCT_NAME } from '@shared/brand'
import { t as tr } from '@shared/i18n'

// git diff/log/show/branch are "without asking", but only without dangerous options (--output, -D, -c … → gitRisk).
export const DEFAULT_AUTO_ALLOW = [
  'git status',
  'git diff',
  'git log',
  'git show',
  'git branch',
  'ls',
  'pwd',
  'npm test',
  'npm run test',
  'npm run typecheck',
  'npm run lint'
]
export const DEFAULT_ALWAYS_ASK = ['git push', 'git reset --hard', 'git clean', 'rm -rf', 'rm -r', 'sudo', 'chmod -R', 'npm publish', 'docker', 'ssh', 'scp']

export function defaultPermissions(projectId: string): ProjectPermissions {
  return {
    projectId,
    allowedDirs: [],
    autoAllow: [...DEFAULT_AUTO_ALLOW],
    alwaysAsk: [...DEFAULT_ALWAYS_ASK],
    deny: [],
    allowTools: [],
    denyTools: [],
    network: 'ask',
    updatedAt: null
  }
}

/** Clean up patterns: collapse whitespace, remove empty and duplicate ones. */
export function normalizePatterns(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const out = list.map((p) => String(p ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean)
  return [...new Set(out)]
}

export const normCmd = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Reads a word from position j (up to whitespace or shell control characters outside quotes). */
function readWordAt(cmd: string, j: number): string {
  let w = ''
  let q: '"' | "'" | null = null
  for (; j < cmd.length; j++) {
    const c = cmd[j]
    if (q) {
      if (c === q) q = null
      w += c
      continue
    }
    if (c === '"' || c === "'") {
      q = c
      w += c
      continue
    }
    if (/\s/.test(c) || ';|&<>()'.includes(c)) break
    w += c
  }
  return lexWords(w)[0]?.text ?? ''
}

/**
 * Command substitutions `…` and $(…) – also inside "…" – as separate commands (checked recursively).
 * Nothing is substituted in '…'. Nested $(…) are returned by the recursive call.
 */
export function extractSubstitutions(cmd: string): string[] {
  const out: string[] = []
  let q: '"' | "'" | null = null
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (q === "'") {
      if (c === "'") q = null
      continue
    }
    if (c === '\\') {
      i++
      continue
    }
    if (c === '"') {
      q = q === '"' ? null : '"'
      continue
    }
    if (c === "'" && !q) {
      q = "'"
      continue
    }
    if (c === '`') {
      let j = i + 1
      let inner = ''
      for (; j < cmd.length && cmd[j] !== '`'; j++) {
        if (cmd[j] === '\\' && j + 1 < cmd.length) {
          inner += cmd[j + 1]
          j++
        } else inner += cmd[j]
      }
      out.push(inner)
      i = j
      continue
    }
    if (c === '$' && cmd[i + 1] === '(') {
      // up to the matching parenthesis (quotes inside respected)
      let depth = 0
      let iq: '"' | "'" | null = null
      let j = i + 1
      for (; j < cmd.length; j++) {
        const d = cmd[j]
        if (iq) {
          if (d === iq) iq = null
          else if (d === '\\' && iq === '"') j++
          continue
        }
        if (d === '\\') {
          j++
          continue
        }
        if (d === '"' || d === "'") iq = d
        else if (d === '(') depth++
        else if (d === ')' && --depth === 0) break
      }
      const inner = cmd.slice(i + 2, j).replace(/^\(/, '').replace(/\)$/, '') // $((…)) arithmetic: drop the parenthesis
      out.push(inner)
      i = j
    }
  }
  return out.map((x) => x.trim()).filter(Boolean)
}

/**
 * Extract heredocs (<<EOF … EOF, <<-'EOF' …) from a shell command: the text is input to the program, not commands –
 * without this, splitCommand checked each line (e.g. Python code to python3) as a separate shell command. With an unquoted
 * delimiter the shell still substitutes $(…) and `…` in the text: these substitutions remain as separate lines
 * ("echo $(…)") and are checked as usual. bodies = the removed text (for the rough sensitive search).
 * Careful: if the shell part (not the heredoc text) contains arithmetic (( … )) – where << is a bit shift –, the
 * command stays unchanged (→ as before).
 */
export function stripHeredocs(cmd: string): { command: string; bodies: string[]; unsure?: boolean } {
  if (!cmd.includes('<<')) return { command: cmd, bodies: [] }
  // If a shell reads the text (bash <<EOF, cat <<EOF | sh, eval, source /dev/stdin …), it's commands: then everything stays
  // as it is (each line is checked as before). Decided roughly from the shell part without heredoc text (below).
  const plain = stripHeredocsRaw(cmd)
  const bare = plain.command.replace(/['"\\]/g, '')
  if (plain.bodies.length && SHELL_READER.test(bare)) return { command: cmd, bodies: [] }
  if (plain.bodies.length && SHELL_ESCAPE.test(bare)) return { command: cmd, bodies: [], unsure: true }
  return plain
}

/** Programs that execute text from stdin or a file as shell commands. */
// also with a path (/bin/sh) and programs with a built-in shell escape (ed: !cmd, sqlite3: .shell, vim: :!, gdb: shell …)
const SHELL_READER =
  /(^|[^\w.-])(bash|sh|zsh|dash|ksh|mksh|fish|csh|tcsh|eval|source|exec|xargs|env|sudo|doas|command|builtin|nohup|time|osascript)(?=$|[\s;&|)])|(^|[\s;&|(])\.\s/
/** Programs with a built-in shell escape: their heredoc text can start commands, but isn't a shell line. */
const SHELL_ESCAPE = /(^|[^\w.-])(ed|red|ex|vi|vim|nvim|view|sqlite3|gdb|lldb|ftp|sftp|mail|mailx|less|more|man|awk|gawk|nawk|perl|expect|tclsh|wish|script)(?=$|[\s;&|)])/

/**
 * Fail-closed: the heredoc text is only removed if the command can be read unambiguously. For anything the shell
 * could read differently than this scanner (substitutions in the shell part, line continuation, CR, unusual end word,
 * unclosed heredoc, substitutions in an unquoted heredoc), the command stays unchanged
 * and is checked line by line as before.
 */
function stripHeredocsRaw(cmd: string): { command: string; bodies: string[]; unsure?: boolean } {
  // unsure: there is a <<, but not unambiguously readable → callers ask instead of interpreting themselves
  const keep = { command: cmd, bodies: [] as string[], unsure: true }
  if (cmd.includes('\r')) return keep
  let out = ''
  const bodies: string[] = []
  const pending: { delim: string; dash: boolean; quoted: boolean }[] = []
  let q: '"' | "'" | null = null
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (q) {
      if (c === q) q = null
      else if (c === '\\' && q === '"') {
        out += c + (cmd[i + 1] ?? '')
        i++
        continue
      }
      out += c
      continue
    }
    if (c === '\\') {
      if (cmd[i + 1] === '\n') return keep
      out += c + (cmd[i + 1] ?? '')
      i++
      continue
    }
    if (c === '"' || c === "'") {
      q = c
      out += c
      continue
    }
    if (c === '(' && cmd[i + 1] === '(') return keep
    // ( after something other than a command start: process substitution <( >( =( @( … – a heredoc inside ends at the
    // parenthesis, the following lines are commands. Exception: name() for function definitions.
    if (c === '(' && cmd[i + 1] !== ')' && i > 0 && !/[\s;&|(]/.test(cmd[i - 1])) return keep
    // Comment until end of line: there << is not a heredoc
    if (c === '#' && (i === 0 || /[\s;&|()]/.test(cmd[i - 1]))) {
      const end = cmd.indexOf('\n', i)
      out += cmd.slice(i, end < 0 ? cmd.length : end)
      i = (end < 0 ? cmd.length : end) - 1
      continue
    }
    if (c === '<' && cmd[i + 1] === '<' && cmd[i + 2] !== '<' && cmd[i - 1] !== '<') {
      let j = i + 2
      const dash = cmd[j] === '-'
      if (dash) j++
      while (cmd[j] === ' ' || cmd[j] === '\t') j++
      let raw = ''
      let quoted = false
      for (; j < cmd.length; j++) {
        const d = cmd[j]
        if (d === '"' || d === "'") {
          quoted = true
          const e = cmd.indexOf(d, j + 1)
          if (e < 0) return keep
          raw += cmd.slice(j + 1, e)
          j = e
          continue
        }
        if (d === '\\') {
          if (cmd[j + 1] === '\n') return keep
          quoted = true
          raw += cmd[j + 1] ?? ''
          j++
          continue
        }
        if (/[\s;&|<>()]/.test(d)) break
        raw += d
      }
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw)) return keep
      pending.push({ delim: raw, dash, quoted })
      out += cmd.slice(i, j)
      i = j - 1
      continue
    }
    if (c === '\n' && pending.length) {
      out += c
      let pos = i + 1
      for (const h of pending) {
        const lines: string[] = []
        let closed = false
        while (pos <= cmd.length) {
          const nl = cmd.indexOf('\n', pos)
          const line = cmd.slice(pos, nl < 0 ? cmd.length : nl)
          pos = nl < 0 ? cmd.length + 1 : nl + 1
          if ((h.dash ? line.replace(/^\t+/, '') : line) === h.delim) {
            closed = true
            break
          }
          lines.push(line)
          if (nl < 0) break
        }
        const body = lines.join('\n')
        // left open or (unquoted) with substitution/continuation in the text: don't interpret ourselves
        if (!closed || (!h.quoted && /[`\\]|\$[({[']/.test(body))) return keep
        bodies.push(body)
      }
      pending.length = 0
      i = pos - 1
      continue
    }
    out += c
  }
  // Substitutions in the shell part (also in "…"): there could be a << that the shell reads differently
  if (pending.length || /[`]|\$[({[']/.test(out)) return keep
  return { command: out, bodies }
}

/**
 * Splits a shell line at &&, ||, ;, | and line breaks (outside quotes).
 * complex = contains redirects into files, input redirects, command substitution or background & → never without asking
 * (2>&1 and the like write into no file and don't count). Parentheses ( ) also split and make the command complex.
 * redirects = targets of output redirects (> file, >> file, &> file), for the protected files check.
 */
export function splitCommand(cmd: string): { parts: string[]; complex: boolean; redirects: string[]; piped: boolean[] } {
  const rawParts: string[] = []
  // per part: is it after a simple pipe "|" (i.e. reads stdin of the previous command)?
  const rawPiped: boolean[] = []
  let nextPiped = false
  const parts = {
    push(p: string, pipeAfter = false) {
      rawParts.push(p)
      rawPiped.push(nextPiped)
      nextPiped = pipeAfter
    }
  }
  const redirects: string[] = []
  let cur = ''
  let q: '"' | "'" | null = null
  let complex = false
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (q) {
      if (c === q) q = null
      else if (c === '\\' && q === '"') {
        if (cmd[i + 1] !== '\n') cur += c + (cmd[i + 1] ?? '')
        i++
        continue
      }
      if (q === '"' && ((c === '$' && cmd[i + 1] === '(') || c === '`')) complex = true
      cur += c
      continue
    }
    if (c === '\\') {
      if (cmd[i + 1] !== '\n') cur += c + (cmd[i + 1] ?? '') // \ + line break = line continuation, dropped
      i++
      continue
    }
    if (c === '"' || c === "'") {
      q = c
      cur += c
      continue
    }
    if (c === '`' || (c === '$' && cmd[i + 1] === '(')) complex = true
    if (c === '(' || c === ')') {
      // Subshell (…), $(…), <(…), function definition, case pattern: split so the content is checked, and never remember
      complex = true
      parts.push(cur)
      cur = ''
      continue
    }
    if (c === '<') complex = true
    if (c === '>') {
      let j = i + 1
      if (cmd[j] === '>' || cmd[j] === '|') j++
      if (cmd[j] === '&') {
        // >&2 / >&- = redirect to a file descriptor; ">& file" writes into a file
        if (/[0-9-]/.test(cmd[j + 1] ?? '')) {
          cur += cmd.slice(i, j + 2)
          i = j + 1
          continue
        }
        j++
      }
      cur += cmd.slice(i, j)
      let k = j
      while (cmd[k] === ' ' || cmd[k] === '\t') k++
      const target = readWordAt(cmd, k)
      if (target) redirects.push(target)
      if (target !== '/dev/null') complex = true // Discarding output writes no file
      i = j - 1
      continue
    }
    const two = cmd.slice(i, i + 2)
    if (two === '&&' || two === '||') {
      parts.push(cur)
      cur = ''
      i++
      continue
    }
    if (two === '&>') {
      cur += '&'
      continue
    }
    if (c === ';' || c === '|' || c === '\n') {
      parts.push(cur, c === '|')
      cur = ''
      continue
    }
    if (c === '&') {
      complex = true
      parts.push(cur)
      cur = ''
      continue
    }
    cur += c
  }
  parts.push(cur)
  const kept = rawParts.map((p, i) => ({ p: normCmd(p), piped: rawPiped[i] })).filter((x) => x.p)
  return { parts: kept.map((x) => x.p), complex, redirects, piped: kept.map((x) => x.piped) }
}

/**
 * Filters after a pipe that only read stdin and write to stdout: head/tail/wc/grep/uniq without file arguments
 * and only with known, harmless options. For them "npm test 2>&1 | tail -40" doesn't ask if "npm test"
 * runs without asking. Anything with special characters, file names or other options falls through (→ normal check).
 */
export function isStdinFilter(part: string): boolean {
  if (!/^[A-Za-z0-9 ._-]+$/.test(part)) return false
  const [prog, ...args] = part.split(' ').filter(Boolean)
  switch (prog) {
    case 'head':
    case 'tail': {
      for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (/^-[nc]?\d+$/.test(a) || /^-[qvf]+$/.test(a)) continue
        if (/^-[nc]$/.test(a) && /^\d+$/.test(args[i + 1] ?? '')) {
          i++
          continue
        }
        return false
      }
      return true
    }
    case 'wc':
      return args.every((a) => /^-[lwcm]+$/.test(a))
    case 'uniq':
      return args.every((a) => /^-[cdui]+$/.test(a))
    case 'grep': {
      const words = args.filter((a) => !a.startsWith('-'))
      return args.filter((a) => a.startsWith('-')).every((a) => /^-[ivnclwxEFoh]+$/.test(a)) && words.length <= 1
    }
    default:
      return false
  }
}

function wildcardRe(pattern: string): RegExp {
  const esc = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${esc}$`)
}

/** "Without asking": command starts with the pattern (at a word boundary); "*" = anything. */
export function matchesPrefix(pattern: string, command: string): boolean {
  const p = normCmd(pattern)
  const c = normCmd(command)
  if (!p) return false
  if (p.includes('*')) return wildcardRe(p).test(c) || wildcardRe(p + ' *').test(c)
  return c === p || c.startsWith(p + ' ')
}

/** "Always ask"/"rejected": pattern occurs anywhere in the command at word boundaries (also after sudo, env …). */
export function matchesAnywhere(pattern: string, command: string): boolean {
  const p = normCmd(pattern)
  const c = normCmd(command)
  if (!p) return false
  if (p.includes('*')) {
    const tokens = c.split(' ')
    for (let i = 0; i < tokens.length; i++) if (matchesPrefix(p, tokens.slice(i).join(' '))) return true
    return false
  }
  return ` ${c} `.includes(` ${p} `)
}

// ---------- Shell words and programs ----------

/** A shell word without quotes; dyn = contains variables, command substitution or wildcards (value only known at runtime). */
export interface ShellWord {
  text: string
  dyn: boolean
}

/** Splits a single command into words (quotes and \ resolved as in the shell). */
export function lexWords(s: string): ShellWord[] {
  const out: ShellWord[] = []
  let cur = ''
  let has = false
  let dyn = false
  let q: '"' | "'" | null = null
  const push = () => {
    if (has) out.push({ text: cur, dyn })
    cur = ''
    has = false
    dyn = false
  }
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (q === "'") {
      if (c === "'") q = null
      else cur += c
      continue
    }
    if (q === '"') {
      if (c === '"') q = null
      else if (c === '\\' && s[i + 1] === '\n') i++ // Line continuation: \ + line break is dropped
      else if (c === '\\' && i + 1 < s.length && '"\\$`'.includes(s[i + 1])) cur += s[++i]
      else {
        if (c === '$' || c === '`') dyn = true
        cur += c
      }
      continue
    }
    if (c === "'" || c === '"') {
      q = c
      has = true
      if (c === "'" && s[i - 1] === '$') dyn = true // $'…' (ANSI-C quoting) is only resolved by the shell
      continue
    }
    if (c === '\\') {
      if (s[i + 1] === '\n') {
        i++ // Line continuation: cu\⏎rl = curl
        continue
      }
      if (i + 1 < s.length) cur += s[++i]
      has = true
      continue
    }
    if (/\s/.test(c)) {
      push()
      continue
    }
    if ('$`*?[{'.includes(c)) dyn = true
    cur += c
    has = true
  }
  push()
  return out
}

// Programs that execute other code (content not checkable for Leitstand) → always ask, never "always allow"
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'mksh', 'tcsh', 'csh', 'ash', 'busybox'])
const INTERPRETER_RE =
  /^(python[0-9.]*|pypy[0-9.]*|node|nodejs|ruby|irb|perl[0-9.]*|php[0-9.]*|lua[0-9.]*|luajit|tclsh|wish|rscript|julia|osascript|pwsh|powershell|awk|gawk|mawk|nawk|groovy|jshell|ts-node|tsx|vite-node|esno)$/i
const PACKAGE_RUNNERS = new Set(['npx', 'bunx', 'pnpx', 'uvx', 'pipx'])
/** Wrappers that execute the following command unchanged → the inner command is checked. */
const TRANSPARENT = new Set(['command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'timeout', 'gtimeout', 'stdbuf', 'ionice', 'caffeinate', 'chronic', 'unbuffer', 'setsid', 'arch', 'noglob', 'nocorrect', '-'])
/**
 * Start commands later, elsewhere or in another environment (terminal multiplexers, schedulers, launchd, chroot,
 * sandbox profile, direnv, flock -c …): what runs in the end can't be checked reliably → always ask, never remember.
 */
const DEFERRED_RUNNERS = new Set(['xcrun', 'hyperfine', 'nodemon', 'watchexec', 'tmux', 'screen', 'script', 'flock', 'direnv', 'open', 'launchctl', 'at', 'batch', 'crontab', 'chroot', 'sandbox-exec', 'systemd-run', 'nsenter', 'unshare'])
/** Subcommands of environment managers that start an arbitrary command in their environment (uv run bash …). */
const RUNNER_SUBCOMMANDS: Record<string, string[]> = {
  uv: ['run', 'tool'],
  poetry: ['run', 'shell'],
  pipenv: ['run', 'shell'],
  pdm: ['run'],
  rye: ['run'],
  hatch: ['run', 'shell'],
  bundle: ['exec'],
  conda: ['run'],
  mamba: ['run'],
  nix: ['run', 'shell', 'develop'],
  'nix-shell': [],
  mise: ['exec', 'x'],
  asdf: ['exec'],
  rbenv: ['exec'],
  pyenv: ['exec'],
  nodenv: ['exec'],
  fnm: ['exec'],
  nvm: ['exec', 'run'],
  volta: ['run']
}
function runnerSubcommand(name: string, rest: ShellWord[]): string | null {
  const subs = Object.hasOwn(RUNNER_SUBCOMMANDS, name) ? RUNNER_SUBCOMMANDS[name] : null // not "constructor"
  if (!subs) return null
  if (!subs.length) return name
  const sub = rest.find((w) => !w.text.startsWith('-'))?.text ?? ''
  return subs.includes(sub) ? `${name} ${sub}` : null
}

// Shell keywords and grouping at the start of a subcommand: transparent, the command behind them is checked
const SHELL_KEYWORDS = new Set(['!', '{', '}', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'case', 'esac', 'function', 'select', 'in', 'coproc'])
const ELEVATE = new Set(['sudo', 'doas', 'su', 'pkexec', 'run0'])
/** Execute the inner command with arguments only known at runtime (stdin, repeated …). */
const REPEATERS = new Set(['xargs', 'watch', 'parallel', 'entr'])
const REMOTE_EXEC = new Set(['ssh', 'mosh', 'telnet', 'rsh'])

/** Program that would be a blanket rule as a "without asking" pattern (shell, interpreter, wrapper …). */
export function isBlanketProgram(name: string): boolean {
  const n = name.toLowerCase()
  return (
    SHELLS.has(n) ||
    INTERPRETER_RE.test(n) ||
    PACKAGE_RUNNERS.has(n) ||
    TRANSPARENT.has(n) ||
    ELEVATE.has(n) ||
    REPEATERS.has(n) ||
    REMOTE_EXEC.has(n) ||
    DEFERRED_RUNNERS.has(n) ||
    SHELL_KEYWORDS.has(n) ||
    n === 'env' ||
    n === 'eval' ||
    n === 'source' ||
    n === '.'
  )
}

const SYSTEM_BIN_DIRS = new Set(['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/sbin', '/usr/sbin', '/usr/local/sbin'])

/**
 * Resolve the program name: /usr/bin/curl, ./node_modules/.bin/x, \curl → curl/x.
 * unambiguous = unambiguous for "without asking" (bare name or system folder). A path in the project
 * (./x, node_modules/.bin/x) could be a different program → only treated as equal for rejected/ask/network.
 */
export function resolveProgram(token: string): { name: string; unambiguous: boolean } {
  const t = token.replace(/^\\+/, '').replace(/^=(?=[^=])/, '') // zsh: =curl = path of curl
  // Program names lowercase: macOS file systems don't distinguish, CURL starts curl
  if (!t.includes('/')) return { name: t.toLowerCase(), unambiguous: true }
  const name = basename(t).toLowerCase()
  return { name, unambiguous: isAbsolute(t) && SYSTEM_BIN_DIRS.has(dirname(normalize(t))) }
}

// Environment variables before a command that can't execute anything. Others (GIT_EXTERNAL_DIFF, NODE_OPTIONS, PATH,
// LD_PRELOAD, DYLD_*, BASH_ENV, GIT_SSH_COMMAND …) can load arbitrary code → always ask.
const SAFE_ENV =
  /^(CI|NODE_ENV|FORCE_COLOR|NO_COLOR|TZ|LANG|LANGUAGE|LC_[A-Z]+|TERM|COLUMNS|LINES|DEBUG|VERBOSE|RUST_BACKTRACE|RUST_LOG|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|HUSKY|SKIP_ENV_VALIDATION)$/

/** Options with their own argument per wrapper (the next word belongs to the option, not the command). */
const OPTS_WITH_ARG: Record<string, Set<string>> = {
  nice: new Set(['-n', '--adjustment']),
  timeout: new Set(['-s', '--signal', '-k', '--kill-after']),
  gtimeout: new Set(['-s', '--signal', '-k', '--kill-after']),
  stdbuf: new Set(['-i', '-o', '-e', '--input', '--output', '--error']),
  ionice: new Set(['-c', '-n', '--class', '--classdata']),
  time: new Set(['-o', '-f', '--output', '--format']),
  exec: new Set(['-a']),
  caffeinate: new Set(['-t', '-w']),
  arch: new Set(['-arch', '-d', '-e']),
  sudo: new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U', '-T', '--user', '--group', '--chdir', '--host', '--prompt']),
  doas: new Set(['-u', '-C']),
  su: new Set(['-c', '-s', '-g', '-G', '--command', '--shell']),
  xargs: new Set(['-I', '-L', '-n', '-P', '-s', '-E', '-d', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--replace', '--max-lines']),
  watch: new Set(['-n', '--interval', '-d']),
  parallel: new Set(['-j', '--jobs', '-S', '--sshlogin']),
  env: new Set(['-u', '--unset', '-C', '--chdir'])
}

function skipOptions(name: string, words: ShellWord[]): ShellWord[] {
  const withArg = OPTS_WITH_ARG[name] ?? new Set<string>()
  let i = 0
  while (i < words.length && words[i].text.startsWith('-') && words[i].text !== '-') {
    const t = words[i].text
    if (t === '--') {
      i++
      break
    }
    i += withArg.has(t) ? 2 : 1
  }
  if (name === 'timeout' || name === 'gtimeout') i++ // Duration
  return words.slice(i)
}

const DIFFLIKE = new Set(['diff', 'log', 'show', 'format-patch', 'whatchanged', 'range-diff', 'diff-tree', 'diff-files', 'diff-index', 'shortlog'])
const GIT_GLOBAL_RISKY = /^(-c.*|-C.*|--config-env(=.*)?|--exec-path(=.*)?|--git-dir(=.*)?|--work-tree(=.*)?|--namespace(=.*)?|--super-prefix(=.*)?|--attr-source(=.*)?)$/
// Configuration keys through which git starts programs
export const GIT_EXEC_KEY = /(^|[=\s])(core\.|alias\.|credential\.|include\.|includeif\.|protocol\.)|\.(sshcommand|pager|editor|hookspath|fsmonitor|textconv|clean|smudge|process|driver|helper|command|cmd|external|uploadpack|receivepack|program|askpass)\b/i

/** Dangerous git options (execute programs, write files, delete branches) → always ask. */
export function gitRisk(args: ShellWord[]): string | null {
  let i = 0
  for (; i < args.length && args[i].text.startsWith('-'); i++) {
    const t = args[i].text
    if (GIT_GLOBAL_RISKY.test(t)) return tr('{option}: configuration or working folder is redirected', { option: `git ${t.split('=')[0]}` })
    if (/^--(git-dir|work-tree|namespace|exec-path)$/.test(t)) i++
  }
  const sub = args[i]?.text ?? ''
  const rest = args.slice(i + 1)
  const texts = rest.map((w) => w.text)
  if (texts.some((t) => /^--(upload-pack|receive-pack|exec)(=|$)/.test(t))) return tr('{command}: option starts a program', { command: `git ${sub}` })
  if (['clone', 'fetch', 'pull', 'ls-remote'].includes(sub) && texts.includes('-u')) return tr('{command}: option starts a program', { command: `git ${sub} -u` })
  if (texts.some((t) => GIT_EXEC_KEY.test(t)) || texts.some((t) => /^--config(=|$)/.test(t))) return tr('git {sub}: sets configuration that starts programs', { sub })
  if (DIFFLIKE.has(sub)) {
    if (texts.some((t) => /^(--output(=|$)|--output-directory(=|$)|-o)/.test(t))) return tr('git {sub} --output: writes to a file', { sub })
    if (rest.some((w) => w.dyn)) return tr('{command}: variables or placeholders in the arguments', { command: `git ${sub}` })
  }
  if (sub === 'branch') {
    const bad = texts.find(
      (t) =>
        /^--(delete|move|copy|force|set-upstream-to|unset-upstream|edit-description)(=|$)/.test(t) || (/^-[a-zA-Z]+$/.test(t) && /[dDmMcCfu]/.test(t.slice(1)))
    )
    if (bad) return tr('git branch {option}: changes or deletes branches', { option: bad })
    if (rest.some((w) => w.dyn)) return tr('{command}: variables or placeholders in the arguments', { command: 'git branch' })
  }
  if (sub === 'grep' && texts.some((t) => t === '-O' || t.startsWith('-O') || t.startsWith('--open-files-in-pager'))) return 'git grep -O: startet ein Programm'
  if (sub === 'config' && !texts.some((t) => ['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l', 'get', 'list'].includes(t)))
    return tr('git config: changes the git configuration')
  if (sub === 'rebase' && texts.some((t) => t === '-x' || /^--exec(=|$)/.test(t))) return 'git rebase --exec: startet Befehle'
  if (sub === 'bisect' && texts[0] === 'run') return 'git bisect run: startet Befehle'
  if (sub === 'submodule' && texts.includes('foreach')) return 'git submodule foreach: startet Befehle'
  if (sub === 'filter-branch' || sub === 'filter-repo') return tr('git {sub}: starts commands', { sub })
  if ((sub === 'difftool' || sub === 'mergetool') && texts.some((t) => /^(-x|-t|--extcmd|--tool)/.test(t))) return tr('git {sub}: starts a program', { sub })
  return null
}

/** Dangerous options of other programs (execute commands or write files). */
function programRisk(name: string, args: ShellWord[]): string | null {
  const texts = args.map((w) => w.text)
  switch (name) {
    case 'git':
      return gitRisk(args)
    case 'find':
      if (texts.some((t) => ['-exec', '-execdir', '-ok', '-okdir'].includes(t))) return 'find -exec: startet Befehle'
      if (texts.some((t) => ['-delete', '-fprint', '-fprint0', '-fprintf', '-fls'].includes(t))) return tr('find: deletes or writes files')
      return null
    case 'rg':
      return texts.some((t) => /^--pre(=|$)/.test(t)) ? 'rg --pre: startet ein Programm' : null
    case 'fd':
      return texts.some((t) => /^(-x|-X|--exec|--exec-batch)(=|$)/.test(t)) ? 'fd --exec: startet Befehle' : null
    case 'tar':
    case 'gtar':
      return texts.some((t) => /^(--to-command|--use-compress-program|--checkpoint-action|--info-script|--new-volume-script|--rsh-command|-I|-F)(=|$)/.test(t))
        ? 'tar: Option startet ein Programm'
        : null
    case 'npm':
      if (['exec', 'x', 'explore'].includes(texts[0] ?? '')) return tr('{command}: runs arbitrary packages', { command: `npm ${texts[0]}` })
      return texts.some((t) => /^--(script-shell|node-options)(=|$)/.test(t)) ? 'npm: Option startet ein Programm' : null
    case 'pnpm':
    case 'yarn':
      return ['dlx', 'exec'].includes(texts[0] ?? '') ? tr('{command}: runs arbitrary packages', { command: `${name} ${texts[0]}` }) : null
    case 'bun':
      return ['test', 'run', 'install', 'i', 'add', 'remove', 'build', 'pm', 'outdated', 'update'].includes(texts[0] ?? '') ? null : tr('{program}: runs code', { program: 'bun' })
    case 'deno':
      return ['test', 'fmt', 'lint', 'check', 'task', 'info', 'doc'].includes(texts[0] ?? '') ? null : tr('{program}: runs code', { program: 'deno' })
    case 'make':
    case 'gmake':
      if (texts.some((t) => /^(--eval|-E|-f|--file|--makefile)(=|$)|^-[^-]*[fE]/.test(t))) return tr('make --eval/-f: rules from the command line or another file')
      return texts.some((t) => /^[A-Za-z_][A-Za-z0-9_]*\+?:?=/.test(t)) ? tr('make VAR=…: variables can redirect commands (SHELL, CC …)') : null
    case 'kubectl':
    case 'oc':
      return ['exec', 'run', 'debug', 'attach'].includes(texts[0] ?? '') ? tr('{command}: runs commands in the container', { command: `${name} ${texts[0]}` }) : null
    case 'docker':
    case 'podman':
      return ['exec', 'run', 'compose'].includes(texts[0] ?? '') ? tr('{command}: runs commands in the container', { command: `${name} ${texts[0]}` }) : null
  }
  return null
}

// ---------- execution-relevant files ----------
// Whoever writes these files gets code to run later without a command being asked for it:
//  .git/ (config: core.hooksPath/pager/fsmonitor/sshCommand, aliases; hooks/*; info/attributes: filter drivers),
//  .gitattributes (filter/diff drivers), .gitmodules (submodule URLs, update=!command), .husky/, .githooks/,
//  .pre-commit-config.yaml, lefthook (git hooks), .envrc (direnv on entering the folder), .npmrc/.yarnrc*
//  (script-shell, yarnPath = JS on the next yarn), .pnpmfile.cjs, .vscode/tasks.json (runOn: folderOpen),
//  .claude/settings*.json + .claude/hooks (hooks, permissions of the Claude CLI), .mcp.json (MCP servers = programs),
//  .codex/, .gemini/settings.json, opencode.json/.opencode/, .grok/ (configuration, MCP servers and plugins of the other CLIs).
// Deliberately not Makefile and the like: their content only runs via a command that is itself checked.
const PROTECTED_DIRS = new Set(['.git', '.husky', '.githooks', '.codex', '.opencode', '.grok'])
const PROTECTED_FILES = new Set([
  '.gitattributes',
  '.gitmodules',
  '.envrc',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.pnpmfile.cjs',
  '.mcp.json',
  '.pre-commit-config.yaml',
  'lefthook.yml',
  '.lefthook.yml',
  'opencode.json',
  'opencode.jsonc'
])

/** Reason if a path is an execution-relevant file (writing → always ask), otherwise null. */
export function protectedPathReason(p: string): string | null {
  if (!p) return null
  const segs = normalize(p).split(/[\\/]+/).filter(Boolean)
  const file = segs.at(-1) ?? ''
  const parent = segs.at(-2) ?? ''
  const dir = segs.slice(0, -1).find((s) => PROTECTED_DIRS.has(s)) ?? (PROTECTED_DIRS.has(file) ? file : null)
  if (dir) return tr('{dir}/ controls what git or a CLI runs later', { dir })
  if (PROTECTED_FILES.has(file)) return tr('{file} controls what is run later', { file })
  if (parent === '.vscode' && file === 'tasks.json') return tr('.vscode/tasks.json can run tasks automatically')
  if (parent === '.claude' && /^settings(\.local)?\.json$/.test(file)) return tr('.claude/{file} contains hooks and permissions', { file })
  if (segs.includes('.claude') && segs.includes('hooks')) return tr('.claude/hooks contains hooks')
  if (parent === '.gemini' && file === 'settings.json') return tr('.gemini/settings.json contains hooks and MCP servers')
  return null
}

const WRITERS = new Set(['tee', 'cp', 'mv', 'ln', 'install', 'rsync', 'dd', 'touch', 'truncate', 'sed', 'gsed', 'perl', 'chmod', 'patch', 'unzip', 'tar'])

// ---------- Analyze subcommand ----------

export interface PartInfo {
  /** Program (resolved) + arguments after unwrapping wrappers and variable assignments. */
  tokens: string[]
  /** Is the program name unambiguous for "without asking"? */
  autoOk: boolean
  /** Nested shell commands (bash -c, eval, find -exec), checked recursively. */
  nested: string[]
  /** The shell itself (bash -c …) – result = result of the nested commands. */
  shellOnly: boolean
  /** Reason for "always ask, never remember". */
  hard: string | null
  /** Interpreter: a "without asking" pattern only applies to the exact same command. */
  interpreter: boolean
  /** git without global options (git -C x push → git push) for rejected/always ask/network. */
  alt: string[] | null
  /** For the level "Frei im Arbeitsordner" (levels.ts): sudo/doas/su …, if prefixed. */
  elevated?: string
  /** Program name only determined at runtime ($CMD …) or eval with variables. */
  dynProgram?: boolean
  /** Content not checkable (interpreter, script, package runner, deferred runners …) – execution without insight. */
  opaque?: boolean
  /** xargs/parallel/watch/entr in front: arguments only come at runtime. */
  repeater?: string
  /** Writes to an execution-relevant file (.git/, hooks, .envrc …). */
  protectedWrite?: boolean
}

/** Words back into a pattern text; spaces inside a word are replaced so patterns only match at word boundaries. */
const WORD_SPACE = '\u2423'
export const joinWords = (ws: string[]) => ws.map((w) => w.replace(/\s+/g, WORD_SPACE)).join(' ')

export function analyzePart(part: string): PartInfo {
  let words = lexWords(part)
  const info: PartInfo = { tokens: [], autoOk: true, nested: [], shellOnly: false, hard: null, interpreter: false, alt: null }
  const hard = (r: string) => (info.hard = info.hard ?? r)
  for (let guard = 0; guard < 12; guard++) {
    // Skip keywords (!, if, then, do, {, …); for/select/case: the head is not a command → only prompt
    while (words.length && SHELL_KEYWORDS.has(words[0].text)) {
      const kw = words[0].text
      words = words.slice(1)
      // function f { … } / coproc NAME { … }: check the body from "{" as a separate command
      const brace = words.findIndex((w) => w.text === '{')
      if ((kw === 'function' || kw === 'coproc') && brace >= 0) {
        hard(tr('Shell construct “{keyword}” – never without asking', { keyword: kw }))
        info.tokens = [kw, ...words.map((w) => w.text)]
        info.nested.push(words.slice(brace + 1).map((w) => w.text).join(' '))
        info.autoOk = false
        return info
      }
      if (kw === 'for' || kw === 'select' || kw === 'case' || kw === 'function') {
        info.opaque = true
        hard(tr('Shell construct “{keyword}” – never without asking', { keyword: kw }))
        info.tokens = [kw, ...words.map((w) => w.text)]
        info.autoOk = false
        return info
      }
    }
    // Variable assignments before the command
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0].text)) {
      const name = words[0].text.split('=')[0]
      if (!SAFE_ENV.test(name)) {
        info.opaque = true
        hard(tr('Environment variable {name} before the command can load code', { name }))
      }
      words = words.slice(1)
    }
    if (!words.length) {
      // only assignments or only keywords (fi, done, }) – not a command of its own
      info.tokens = lexWords(part)
        .map((w) => w.text)
        .filter((t) => !SHELL_KEYWORDS.has(t))
      info.autoOk = false
      if (!info.tokens.length) info.shellOnly = true
      return info
    }
    const w0 = words[0]
    if (w0.dyn) {
      info.dynProgram = true
      hard(tr('Program name is only known at runtime (variable or placeholder)'))
      info.tokens = words.map((w) => w.text)
      info.autoOk = false
      return info
    }
    const { name, unambiguous } = resolveProgram(w0.text)
    // Uppercase letters in the program name (GIT status): no "without asking", remember nothing
    if (/[A-Z]/.test(w0.text)) info.autoOk = false
    if (!unambiguous) info.autoOk = false
    const rest = words.slice(1)
    const lname = name.toLowerCase()
    if (lname === 'env') {
      if (rest.some((w) => /^(-S|--split-string|-P)/.test(w.text))) {
        info.opaque = true
        hard(tr('env -S/-P: command cannot be checked'))
      }
      const after = skipOptions('env', rest)
      if (!after.length || after.every((w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text))) {
        hard(tr('env without a command shows the environment (including secrets)'))
        info.tokens = [name, ...rest.map((w) => w.text)]
        return info
      }
      words = after
      continue
    }
    if (lname === 'command' && rest[0] && /^-[vV]$/.test(rest[0].text)) {
      info.tokens = [name, ...rest.map((w) => w.text)]
      return info
    }
    if (TRANSPARENT.has(lname)) {
      const after = skipOptions(lname, rest)
      if (!after.length) {
        info.tokens = [name]
        return info
      }
      words = after
      continue
    }
    if (ELEVATE.has(lname)) {
      info.elevated = info.elevated ?? name
      hard(tr('{program}: command with elevated privileges', { program: name }))
      if (lname === 'su') {
        info.tokens = [name, ...rest.map((w) => w.text)]
        const c = rest.findIndex((w) => w.text === '-c' || w.text === '--command')
        if (c >= 0 && rest[c + 1]) info.nested.push(rest[c + 1].text)
        return info
      }
      const after = skipOptions(lname, rest)
      if (!after.length) {
        info.tokens = [name, ...rest.map((w) => w.text)]
        return info
      }
      words = after
      continue
    }
    if (REPEATERS.has(lname)) {
      info.repeater = info.repeater ?? name
      hard(tr('{program} runs commands with arguments that are only known at runtime', { program: name }))
      const after = skipOptions(lname, rest)
      if (!after.length) {
        info.tokens = [name, ...rest.map((w) => w.text)]
        return info
      }
      if (lname === 'watch') info.nested.push(after.map((w) => w.text).join(' ')) // watch passes on to sh -c
      words = after
      continue
    }
    if (lname === 'eval') {
      info.tokens = [name, ...rest.map((w) => w.text)]
      info.nested.push(rest.map((w) => w.text).join(' '))
      info.shellOnly = true
      if (rest.some((w) => w.dyn)) {
        info.dynProgram = true
        hard(tr('eval with variables: command only known at runtime'))
      }
      return info
    }
    info.tokens = [name, ...rest.map((w) => w.text)]
    if (SHELLS.has(lname)) {
      // bash -c 'script' → check the script; bash file.sh / bash < x → not checkable
      let i = 0
      let hasC = false
      for (; i < rest.length && /^[-+]/.test(rest[i].text); i++) {
        const t = rest[i].text
        if (t === '--') {
          i++
          break
        }
        if (!t.startsWith('--') && t.slice(1).includes('c')) hasC = true
        if (t === '-o' || t === '+o' || t === '-O' || t === '+O') i++
      }
      if (hasC && rest[i]) {
        info.nested.push(rest[i].text)
        info.shellOnly = true
      } else {
        info.opaque = true
        hard(tr('{program} runs a script whose content cannot be checked', { program: name }))
      }
      return info
    }
    if (lname === 'source' || lname === '.') {
      info.opaque = true
      hard(tr('{program} runs a script whose content cannot be checked', { program: name }))
      return info
    }
    if (INTERPRETER_RE.test(lname)) {
      info.interpreter = true
      info.opaque = true
      hard(tr('{program} runs code that {product} cannot check', { program: name, product: PRODUCT_NAME }))
      return info
    }
    if (PACKAGE_RUNNERS.has(lname)) {
      info.opaque = true
      hard(tr('{program} downloads and starts arbitrary packages', { program: name }))
      return info
    }
    const runner = runnerSubcommand(lname, rest)
    if (runner) {
      info.opaque = true
      hard(tr('{program} starts arbitrary commands in its own environment – cannot be checked', { program: runner }))
      return info
    }
    if (DEFERRED_RUNNERS.has(lname)) {
      info.opaque = true
      hard(tr('{program} starts commands later, elsewhere or in another environment – cannot be checked', { program: name }))
      return info
    }
    if (REMOTE_EXEC.has(lname)) {
      hard(tr('{program} runs commands on another machine', { program: name }))
      return info
    }
    if (lname === 'git') {
      let k = 0
      while (k < rest.length && rest[k].text.startsWith('-')) k += /^(-C|-c|--git-dir|--work-tree|--namespace|--config-env|--super-prefix|--exec-path|--attr-source)$/.test(rest[k].text) ? 2 : 1
      if (k > 0) info.alt = [name, ...rest.slice(k).map((w) => w.text)]
    }
    const risk = programRisk(lname, rest)
    if (risk) hard(risk)
    if (lname === 'find') {
      // find … -exec command {} ; → additionally check command (rejected/always ask)
      const texts = rest.map((w) => w.text)
      texts.forEach((t, k) => {
        if (['-exec', '-execdir', '-ok', '-okdir'].includes(t)) {
          const end = texts.findIndex((x, m) => m > k && (x === ';' || x === '+'))
          info.nested.push(texts.slice(k + 1, end < 0 ? undefined : end).filter((x) => x !== '{}').join(' '))
        }
      })
    }
    if (WRITERS.has(lname)) {
      for (const w of rest) {
        const target = w.text.startsWith('of=') ? w.text.slice(3) : w.text
        const r = protectedPathReason(target)
        if (r && !target.startsWith('-')) {
          info.protectedWrite = true
          hard(tr('Writes to an execution-relevant file: {file}', { file: r }))
          break
        }
      }
    }
    return info
  }
  hard(tr('Too many nested wrappers'))
  return info
}

const NETWORK_CMDS = new Set(['curl', 'wget', 'ssh', 'scp', 'sftp', 'rsync', 'nc', 'ncat', 'telnet', 'ftp', 'http', 'https', 'ping'])
/**
 * git subcommands with their own sub-subcommands (git remote add, git stash drop …): a pattern "git remote" only covers
 * the read-only ones (first word after it from this list, or none at all). Empty list = only without a further word.
 */
export const GIT_MULTI: Record<string, Set<string>> = {
  // "show" queries the server without -n (network), hence not read-only
  remote: new Set(['get-url']),
  stash: new Set(['list', 'show']),
  submodule: new Set(['status', 'summary']),
  worktree: new Set(['list']),
  notes: new Set(['list', 'show']),
  reflog: new Set(['show']),
  'sparse-checkout': new Set(['list']),
  lfs: new Set(['ls-files', 'status', 'env']),
  bisect: new Set(['log', 'view', 'visualize']),
  config: new Set(['--get', '--get-all', '--list', '-l', 'get', 'list']),
  tag: new Set(['-l', '--list']),
  'symbolic-ref': new Set([]),
  'update-ref': new Set([]),
  replace: new Set(['-l', '--list']),
  maintenance: new Set([]),
  rerere: new Set(['status', 'diff', 'remaining']),
  credential: new Set([])
}
/** Switches that may precede the sub-subcommand (git remote -v set-url … stays writing). */
const GIT_MULTI_FLAGS: Record<string, Set<string>> = { remote: new Set(['-v', '--verbose']) }
/** Here the read-only entries are options themselves (git tag -l <pattern>), only patterns or keys follow. */
const GIT_MULTI_OPTION_MODE = new Set(['config', 'tag', 'replace'])

/**
 * Checks "git <sub> …" with sub-subcommands: skip leading switches, then the next word must be read-only
 * (or none follow at all). Returns the index after the checked word or null (not read-only).
 */
function gitMultiReadEnd(lcTokens: string[], multi: Set<string>): number | null {
  const sub = lcTokens[1]
  let i = 2
  const flags = GIT_MULTI_FLAGS[sub]
  while (flags && i < lcTokens.length && flags.has(lcTokens[i])) i++
  const next = lcTokens[i]
  if (next === undefined) return GIT_MULTI_BARE_WRITES.has(sub) ? null : i
  if (!GIT_MULTI_OPTION_MODE.has(sub) && next.startsWith('-')) return null
  return multi.has(next) ? i + 1 : null
}

/** Without a further word not read-only (git stash = git stash push). */
const GIT_MULTI_BARE_WRITES = new Set(['stash', 'update-ref', 'maintenance', 'bisect', 'worktree', 'lfs', 'sparse-checkout', 'symbolic-ref', 'credential', 'rerere'])

/** Network via sub-subcommands (program, subcommand, sub-subcommand). */
const NETWORK_TRIPLES: string[][] = [
  ['git', 'submodule', 'update'],
  ['git', 'submodule', 'init'],
  ['git', 'submodule', 'sync'],
  ['git', 'submodule', 'foreach'],
  ['git', 'lfs', 'pull'],
  ['git', 'lfs', 'fetch'],
  ['git', 'lfs', 'push'],
  ['git', 'lfs', 'clone'],
  ['git', 'remote', 'update'],
  ['git', 'remote', 'prune'],
  ['git', 'remote', 'set-head'],
  ['git', 'remote', 'show']
]

const NETWORK_SUB: Record<string, string[]> = {
  git: ['push', 'pull', 'fetch', 'clone', 'ls-remote'],
  npm: ['install', 'i', 'ci', 'publish', 'add', 'update'],
  pnpm: ['install', 'i', 'add', 'publish', 'update'],
  yarn: ['add', 'install', 'publish'],
  bun: ['add', 'install'],
  pip: ['install'],
  pip3: ['install'],
  brew: ['install', 'upgrade', 'update'],
  gh: ['pr', 'issue', 'api', 'repo', 'release'],
  npx: []
}

/** Does the command access the network? (heuristic by program and subcommand; wrappers and paths are resolved) */
export function isNetworkCommand(part: string): boolean {
  const info = analyzePart(part)
  const tokens = info.alt ?? info.tokens
  const a = tokens[0]
  if (!a) return false
  const bin = resolveProgram(a).name
  if (NETWORK_CMDS.has(bin)) return true
  if (bin === 'npx' || bin === 'bunx' || bin === 'pnpx' || bin === 'uvx') return true
  const subs = NETWORK_SUB[bin]
  if (!subs) return false
  // git -C x push and the like: first non-option token
  const b = tokens.slice(1).find((t) => !t.startsWith('-'))
  if (b && subs.includes(b)) return true
  const nonOpt = tokens.filter((t) => !t.startsWith('-'))
  return NETWORK_TRIPLES.some(([p, s1, s2]) => bin === p && nonOpt[1] === s1 && nonOpt[2] === s2)
}

/**
 * Suggestion of what "always allow" remembers for a command: program + subcommands up to the first option/file (max. 3 words).
 * At least two words (program + subcommand): a single "npm"/"git"/"make" would be a blanket rule for everything.
 * Empty (= remember nothing) if the program would be a blanket rule (shell, interpreter, wrapper, sudo, xargs …).
 */
export function rememberPatternFor(part: string): string {
  const a = analyzePart(part)
  const tokens = a.tokens
  if (!tokens.length || a.hard || a.nested.length || isBlanketProgram(tokens[0])) return ''
  // git remote/stash/submodule …: only remember the 3-word pattern with a read-only sub-subcommand, otherwise nothing
  const multi = tokens[0] === 'git' ? GIT_MULTI[tokens[1] ?? ''] : undefined
  if (multi) {
    // only "git <sub> <read-only word>" without preceding switches – we don't remember a pattern ending in a switch
    const third = tokens[2]
    if (!third || !multi.has(third) || (third.startsWith('-') && !GIT_MULTI_OPTION_MODE.has(tokens[1]))) return ''
    if (/[A-Z]/.test(lexWords(part).map((w) => w.text).join(' '))) return ''
    return `git ${tokens[1]} ${third}`
  }
  const out: string[] = []
  for (const t of tokens) {
    if (out.length >= 3) break
    if (out.length > 0 && (t.startsWith('-') || /[/.=:"'$*?[{~\\\s]/.test(t))) break
    out.push(t)
  }
  // no remembered word may itself be a wrapper/interpreter (e.g. "uv run bash")
  // Never remember patterns with uppercase letters (even if the program name was lowercased for the comparison)
  const rawWords = lexWords(part).map((w) => w.text)
  if (out.some((w) => /[A-Z]/.test(w) || rawWords.some((r) => r !== w && r.toLowerCase() === w))) return ''
  if (out.some((w) => isBlanketProgram(resolveProgram(w).name)) || out.some((w, k) => k > 0 && RUNNER_SUBCOMMANDS[out[k - 1]]?.includes(w))) return ''
  if (out.length === 1 && SINGLE_WORD_REMEMBER.has(out[0])) return out[0]
  return out.length >= 2 ? out.join(' ') : ''
}

/** Does a "without asking" pattern apply to the (unwrapped) command? Never blanket rules for wrappers/shells, interpreters only exact. */
export function autoAllowMatches(pattern: string, canon: string, interpreter: boolean): boolean {
  let p = normCmd(pattern)
  const first = resolveProgram(lexWords(p)[0]?.text ?? '').name
  if (!first) return false
  const rest = p.split(' ').slice(1)
  p = [first, ...rest].join(' ') // The pattern's program name lowercase (arguments stay, npm run TEST ≠ npm run test)
  if (isBlanketProgram(first)) return interpreter && INTERPRETER_RE.test(first) && p.split(' ').length > 1 && joinWords(lexWords(p).map((w) => w.text)) === canon
  return matchesPrefix(p, canon)
}

/**
 * Allow list of options that may follow a "without asking" prefix (per program/subcommand, longest
 * match applies). Principle: arguments after the prefix are only words without a leading "-" and without "=" or options from
 * this list. Everything else is asked – this handles abbreviated long options (git branch --del = --delete, getopt_long),
 * --userconfig/--script-shell for npm, make --ev=/-C/X::= and the like all at once, without knowing every program.
 */
const SAFE_OPTIONS: Record<string, RegExp> = {
  'git status': /^(-s|--short|-b|--branch|--porcelain|-sb)$/,
  'git log': /^(--oneline|-n\d+|-\d+|-n|--stat|--graph|--all|--decorate)$/,
  'git diff': /^(--stat|--name-only|--name-status|--cached|--staged)$/,
  'git show': /^(--stat|--name-only|--name-status)$/,
  'git branch': /^(-a|-r|-v|-vv|--list|--show-current)$/,
  ls: /^-[lahR1AFtrS]+$/,
  pwd: /^(-L|-P)$/,
  mkdir: /^-[pv]+$/
}

/**
 * Programs for which "always allow" may remember the single program word: they only create folders/empty files
 * (read no contents, execute nothing, delete nothing). Without this list a card for "mkdir -p test" never offered
 * "Immer erlauben", because single words otherwise count as blanket rules (npm, git, make …).
 */
const SINGLE_WORD_REMEMBER = new Set(['mkdir', 'touch'])

/**
 * "Without asking" for an unwrapped command: 'allow', a reason (pattern matches, but an argument isn't
 * allowed → ask, not rememberable) or null (no pattern matches).
 */
function autoAllowArgs(patterns: string[], tokens: string[], canon: string): 'allow' | string | null {
  let reason: string | null = null
  for (const pat of patterns) {
    if (!autoAllowMatches(pat, canon, false)) continue
    const pw = normCmd(pat).split(' ')
    if (pw.slice(0, -1).includes('*')) continue // Wildcard in the middle of the pattern: never without asking
    const fixed = pw.filter((w) => w !== '*').length
    const lcTokens = tokens.map((t) => t.toLowerCase())
    const key = Object.keys(SAFE_OPTIONS)
      .filter((k) => k.split(' ').every((w, i) => lcTokens[i] === w))
      .sort((a, b) => b.length - a.length)[0]
    // "*" at the end stands for exactly one word (script name or the like) that follows the same rules
    let extra = tokens.slice(fixed)
    // git remote/stash/…: if the pattern only covers "git <sub>", the next word must be read-only (otherwise git remote add …)
    const multi = lcTokens[0] === 'git' ? GIT_MULTI[lcTokens[1] ?? ''] : undefined
    if (multi) {
      // regardless of pattern length: even a remembered "git remote -v" must not cover "git remote -v set-url …"
      const end = gitMultiReadEnd(lcTokens, multi)
      if (end === null) {
        reason = reason ?? tr('‚{command}‘ is not read-only – only with asking', { command: tokens.slice(0, 4).join(' ') })
        continue
      }
      extra = tokens.slice(Math.max(fixed, end))
    }
    const bad = extra.find((t) => (t.startsWith('-') || t.includes('=')) && !(key && SAFE_OPTIONS[key].test(t)))
    if (!bad) return 'allow'
    reason = reason ?? tr('‚{option}‘ is not in the list of safe options for ‚{command}‘ – only with asking', { option: bad, command: pw.filter((w) => w !== '*').join(' ') })
  }
  return reason
}

export interface PermissionContext {
  /** Project folder and thread work folder (worktree). */
  roots: string[]
  /** Base for relative paths (the thread's work folder). */
  cwd: string
  /** Folders free for reading only (Leitstand's skill library): reading without a card, writing still asks. */
  readRoots?: string[]
}

const SHELL_TOOLS = new Set(['bash', 'shell', 'run_shell_command', 'command_execution', 'exec_command'])
const FILE_TOOLS = new Set([
  'read',
  'write',
  'edit',
  'multiedit',
  'notebookedit',
  'glob',
  'grep',
  'ls',
  'list',
  'read_file',
  'write_file',
  'replace',
  'edit_file',
  'read_many_files',
  'list_directory',
  'search_file_content',
  'external_directory',
  'patch',
  'apply_patch'
])
export const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'notebookedit', 'write_file', 'replace', 'edit_file', 'patch', 'apply_patch'])
const WEB_TOOLS = new Set(['webfetch', 'websearch', 'web_fetch', 'web_search', 'google_web_search'])

export function toolCategory(toolName: string): 'shell' | 'file' | 'web' | 'other' {
  const n = toolName.toLowerCase()
  if (SHELL_TOOLS.has(n)) return 'shell'
  if (FILE_TOOLS.has(n)) return 'file'
  if (WEB_TOOLS.has(n)) return 'web'
  return 'other'
}

export function pathOf(input: Record<string, unknown>): string | null {
  for (const k of ['file_path', 'filePath', 'path', 'notebook_path', 'absolute_path', 'filepath', 'directory']) {
    const v = input[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return null
}

/** Is p inside one of the folders (or is it one of them)? */
export function isInside(p: string, dirs: string[]): boolean {
  return dirs.some((d) => {
    const dd = resolve(d)
    return p === dd || p.startsWith(dd.endsWith(sep) ? dd : dd + sep)
  })
}

const networkVerdict = (n: NetworkPolicy): PermissionVerdict => (n === 'allow' ? 'allow' : n === 'deny' ? 'deny' : 'ask')
const networkDenied = (): PermissionCheck => ({ verdict: 'deny', reason: tr('Network access is denied in this project'), canRemember: false, remember: null })

// Separators for the raw text check: whitespace and shell characters (word = everything in between)
const RAW_SEP = /[\s`(){};|&<>"'=$#]+/

/**
 * Safety net against future parser gaps: rough check of the raw text for words from "rejected" rules (all words of the rule
 * contiguous, "*" and everything after ignored) and – with "Netzwerk: ablehnen" – for network programs.
 * False positives (echo curl, commit message with "curl") are deliberately accepted.
 */
function rawTextNet(perms: ProjectPermissions, command: string): PermissionCheck | null {
  // two readings, both without quote logic: quotes as separators and quotes (including a preceding $) removed
  // (r""m → rm, cu''rl → curl, cu$'r'l → curl)
  const base = command.replace(/\\\n/g, '').replace(/\\/g, '').toLowerCase()
  const words = [...base.split(RAW_SEP), '\u0000', ...base.replace(/\$?["']/g, '').split(RAW_SEP)].filter(Boolean)
  // first word resolved as program (/usr/bin/curl, =curl), the rest literally
  const hasSeq = (seq: string[]) =>
    seq.length > 0 && words.some((_, i) => seq.every((s, k) => (k === 0 ? resolveProgram(words[i]).name === resolveProgram(s).name : words[i + k] === s)))
  for (const rule of perms.deny) {
    const seq = normCmd(rule.split('*')[0].toLowerCase()).split(' ').filter(Boolean)
    if (seq.length && hasSeq(seq))
      return { verdict: 'deny', reason: tr('Word ‚{word}‘ in the command – denied by project rule ‚{rule}‘', { word: seq.join(' '), rule }), canRemember: false, remember: null }
  }
  if (perms.network === 'deny') {
    const hit =
      words.map((w) => resolveProgram(w).name).find((w) => NETWORK_CMDS.has(w) || ['npx', 'bunx', 'pnpx', 'uvx'].includes(w)) ??
      Object.entries(NETWORK_SUB)
        .flatMap(([p, subs]) => subs.map((s) => [p, s]))
        .concat(NETWORK_TRIPLES)
        .find((pair) => hasSeq(pair))
        ?.join(' ')
    if (hit) return { verdict: 'deny', reason: tr('Word ‚{word}‘ in the command – network access is denied in this project', { word: hit }), canRemember: false, remember: null }
  }
  return null
}

/**
 * "Simple" command: only letters, digits, spaces and - _ . / , : = + @ %, parts separated by &&, ; or |;
 * allowed at the end: 2>&1, >/dev/null, 2>/dev/null. Only such commands can run "without asking" or be remembered –
 * so any future gap in the shell parser (quotes, $'…', # comments …) has no consequence for ALLOW.
 */
export function isSimpleCommand(command: string): boolean {
  // 2>&1 and >/dev/null at the end of a part (also before "| tail") are harmless
  const strip = (x: string) => {
    let c = x.trim()
    for (let prev = ''; prev !== c; ) {
      prev = c
      c = c.replace(/\s*(2>&1|[12]?>\s?\/dev\/null)$/, '').trim()
    }
    return c
  }
  if (!strip(command)) return false
  return command.split(/&&|;|\|/).every((p) => {
    const c = strip(p)
    return /^[A-Za-z0-9 \-_.\/,:=+@%]+$/.test(c) && c.length > 0
  })
}

const notSimple = (): PermissionCheck => ({
  verdict: 'ask',
  reason: tr('Special characters in the command (quotes, $, brackets …) – never without asking'),
  canRemember: false,
  remember: null
})

/** Checks a shell command against the project permissions (nested commands in bash -c, eval, find -exec recursively). */
export function checkCommand(perms: ProjectPermissions, command: string, depth = 0): PermissionCheck {
  if (depth > 4) return { verdict: 'ask', reason: tr('Command nested too deeply'), canRemember: false, remember: null }
  // Heredoc text is input, not commands (substitutions in it remain as separate lines); rejected patterns are still checked by
  // the raw text check below on the original text – also in the heredoc (python3 - <<EOF … os.system('rm -rf /') …)
  const original = command
  if (depth === 0) command = stripHeredocs(command).command
  const { parts, complex, redirects, piped } = splitCommand(command)
  if (!parts.length) return { verdict: 'ask', reason: tr('Empty command'), canRemember: false, remember: null }
  type Ask = { reason: string; forced: boolean; remember: string }
  let ask = null as Ask | null
  let asks = 0
  const addAsk = (a: Ask) => {
    asks++
    const prev: Ask | null = ask
    if (a.forced) ask = prev && prev.forced ? prev : a
    else ask = prev ?? a
  }
  for (const target of redirects) {
    const r = protectedPathReason(target)
    if (r) addAsk({ reason: tr('Redirect into an execution-relevant file: {file}', { file: r }), forced: true, remember: '' })
  }
  // Check command substitutions (`…`, $(…), also in "…") as separate commands
  for (const sub of extractSubstitutions(command)) {
    const r = checkCommand(perms, sub, depth + 1)
    if (r.verdict === 'deny') return r
    if (r.verdict === 'ask') addAsk({ reason: r.reason, forced: true, remember: '' })
  }
  for (const [idx, part] of parts.entries()) {
    const a = analyzePart(part)
    const canon = joinWords(a.tokens)
    const alt = a.alt ? joinWords(a.alt) : null
    // rejected/always ask: case-insensitive (stricter, CURL = curl)
    const lc = (x: string) => x.toLowerCase()
    const hit = (p: string) =>
      matchesAnywhere(lc(p), lc(part)) || matchesAnywhere(lc(p), lc(canon)) || (alt !== null && matchesAnywhere(lc(p), lc(alt)))
    const d = perms.deny.find(hit)
    if (d) return { verdict: 'deny', reason: tr('Denied by project rule ‚{rule}‘', { rule: d }), canRemember: false, remember: null }
    const al = perms.alwaysAsk.find(hit)
    for (const n of a.nested) {
      const r = checkCommand(perms, n, depth + 1)
      if (r.verdict === 'deny') return r
      if (r.verdict === 'ask') addAsk({ reason: r.reason, forced: !r.canRemember || !!a.hard || !!al, remember: r.remember?.value ?? '' })
    }
    if (perms.network === 'deny' && isNetworkCommand(part)) return networkDenied()
    if (al) {
      addAsk({ reason: tr('‚{pattern}‘ is always asked', { pattern: al }), forced: true, remember: '' })
      continue
    }
    if (piped[idx] && isStdinFilter(part)) continue // only reads the output of the previous command
    if (a.shellOnly && !a.hard) continue // Result = nested commands
    if (a.hard) {
      if (a.interpreter && perms.autoAllow.some((p) => autoAllowMatches(p, canon, true))) continue
      addAsk({ reason: a.hard, forced: true, remember: '' })
      continue
    }
    if (a.autoOk) {
      const r = autoAllowArgs(perms.autoAllow, a.tokens, canon)
      if (r === 'allow') continue
      if (r) {
        addAsk({ reason: r, forced: true, remember: '' })
        continue
      }
    }
    const remember = rememberPatternFor(part)
    if (isNetworkCommand(part)) {
      const v = networkVerdict(perms.network)
      if (v === 'allow') continue
      addAsk({ reason: tr('Network access'), forced: !remember, remember })
      continue
    }
    addAsk({ reason: a.autoOk ? tr('No matching pattern “without asking”') : tr('Program with path – only with asking'), forced: !remember, remember })
  }
  // Network: if the rough raw text check finds a rejected word, "rejected" applies even without a match from parsing
  if (depth === 0) {
    const net = rawTextNet(perms, original)
    if (net) return net
  }
  const fin = ask as Ask | null
  const simple = depth > 0 || isSimpleCommand(command)
  if (!fin && !simple) return notSimple()
  if (!fin && complex) return { verdict: 'ask', reason: tr('Redirect or command substitution – never without asking'), canRemember: false, remember: null }
  if (!fin) return { verdict: 'allow', reason: tr('All parts match “without asking”'), canRemember: false, remember: null }
  const canRemember = !fin.forced && asks === 1 && !complex && !!fin.remember && simple
  return { verdict: 'ask', reason: fin.reason, canRemember, remember: canRemember ? { kind: 'command', value: fin.remember } : null }
}

// Lifecycle scripts that npm/pnpm/yarn start without their own command
const LIFECYCLE_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare', 'preprepare', 'postprepare', 'prepublish', 'prepublishOnly', 'prepack', 'postpack', 'uninstall']

/** Script names that run via a "without asking" pattern (npm test, npm run lint …): changing them = code without asking. */
function autoAllowedScriptNames(perms: ProjectPermissions): string[] {
  const out = new Set<string>()
  for (const p of perms.autoAllow) {
    const t = normCmd(p).split(' ')
    if (!['npm', 'pnpm', 'yarn', 'bun'].includes(t[0] ?? '')) continue
    if (t[1] === 'run' || t[1] === 'run-script') {
      if (t[2] && t[2] !== '*') out.add(t[2])
      else return ['*']
    } else if (t[1] && !t[1].startsWith('-')) out.add(t[1])
  }
  for (const s of ['test', 'start']) if (out.has(s)) out.add(`pre${s}`).add(`post${s}`)
  return [...out]
}

/** Does a write to package.json change scripts that would run without asking? */
function touchesAutoScripts(perms: ProjectPermissions, input: Record<string, unknown>): boolean {
  const texts: string[] = []
  const collect = (v: unknown) => {
    if (typeof v === 'string') texts.push(v)
    else if (Array.isArray(v)) v.forEach(collect)
    else if (v && typeof v === 'object') Object.values(v).forEach(collect)
  }
  for (const k of ['content', 'new_string', 'newString', 'edits', 'new_source', 'patch']) collect(input[k])
  // Unified diff (OpenCode): only added lines
  if (typeof input.diff === 'string') texts.push(input.diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n'))
  const t = texts.join('\n')
  if (!t) return false
  const names = autoAllowedScriptNames(perms)
  if (/"scripts"\s*:/.test(t)) return true
  const keys = names.includes('*') ? null : [...LIFECYCLE_SCRIPTS, ...names]
  if (!keys) return /"[^"\n]+"\s*:\s*"/.test(t)
  return keys.some((k) => new RegExp(`"${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:`).test(t))
}

/** Checks an arbitrary tool call (name as reported by the harness). */
export function evaluatePermission(perms: ProjectPermissions, ctx: PermissionContext, toolName: string, input: Record<string, unknown>): PermissionCheck {
  const cat = toolCategory(toolName)
  // Connector tools (mcp__<connector>__<tool>): tool-specific rule before connector rule, "reject" without a card
  const mcp = splitMcpToolName(toolName)
  if (mcp?.tool) {
    const { policy, source } = connectorPolicy(perms, mcp.server, mcp.tool)
    const vars = { tool: mcp.tool, connector: mcp.server }
    if (policy === 'deny')
      return { verdict: 'deny', reason: source === 'tool' ? tr('Tool ‚{tool}‘ of connector ‚{connector}‘ is denied in this project', vars) : tr('Connector ‚{connector}‘ is denied in this project', vars), canRemember: false, remember: null }
    if (policy === 'allow')
      return { verdict: 'allow', reason: source === 'tool' ? tr('Tool ‚{tool}‘ of connector ‚{connector}‘ is allowed in this project', vars) : tr('Connector ‚{connector}‘ is allowed in this project', vars), canRemember: false, remember: null }
    return { verdict: 'ask', reason: tr('Connector tool ({connector} → {tool})', vars), canRemember: true, remember: { kind: 'tool', value: toolName } }
  }
  if ((perms.denyTools ?? []).includes(toolName)) return { verdict: 'deny', reason: tr('‚{tool}‘ is denied in this project', { tool: toolName }), canRemember: false, remember: null }
  // "mcp__github" allows all tools of this connector (mcp__github__*)
  if (cat !== 'shell' && cat !== 'file' && perms.allowTools.some((t) => t === toolName || (t.startsWith('mcp__') && toolName.startsWith(t + '__')))) {
    if (cat === 'web' && perms.network === 'deny') return networkDenied()
    return { verdict: 'allow', reason: tr('‚{tool}‘ is allowed in this project', { tool: toolName }), canRemember: false, remember: null }
  }
  if (cat === 'shell') {
    const raw = input.command
    const cmd = Array.isArray(raw) ? raw.map(String).join(' ') : String(raw ?? input.cmd ?? '')
    return checkCommand(perms, cmd)
  }
  if (cat === 'file') {
    const p = pathOf(input)
    if (!p) return { verdict: 'allow', reason: tr('No path: in the working folder'), canRemember: false, remember: null }
    const abs = isAbsolute(p) ? resolve(p) : resolve(ctx.cwd, p)
    if (WRITE_TOOLS.has(toolName.toLowerCase())) {
      const r = protectedPathReason(abs)
      if (r) return { verdict: 'ask', reason: tr('Execution-relevant file: {file}', { file: r }), canRemember: false, remember: null }
      if (basename(abs) === 'package.json' && touchesAutoScripts(perms, input))
        return { verdict: 'ask', reason: tr('package.json: changes scripts that otherwise run without asking'), canRemember: false, remember: null }
    }
    if (perms.allowTools.includes(toolName))
      return { verdict: 'allow', reason: tr('‚{tool}‘ is allowed in this project', { tool: toolName }), canRemember: false, remember: null }
    if (isInside(abs, [...ctx.roots, ...perms.allowedDirs])) return { verdict: 'allow', reason: tr('In an allowed folder'), canRemember: false, remember: null }
    if (ctx.readRoots?.length && !WRITE_TOOLS.has(toolName.toLowerCase()) && isInside(abs, ctx.readRoots))
      return { verdict: 'allow', reason: tr('Skill library: reading is free'), canRemember: false, remember: null }
    const dir = toolName.toLowerCase() === 'external_directory' || toolName.toLowerCase() === 'ls' || toolName.toLowerCase() === 'glob' ? abs : dirname(abs)
    return { verdict: 'ask', reason: tr('Outside the allowed folders'), canRemember: true, remember: { kind: 'dir', value: dir } }
  }
  if (cat === 'web') {
    const v = networkVerdict(perms.network)
    if (v === 'allow') return { verdict: 'allow', reason: tr('Network is allowed in this project'), canRemember: false, remember: null }
    if (v === 'deny') return networkDenied()
    return { verdict: 'ask', reason: tr('Network access'), canRemember: true, remember: { kind: 'tool', value: toolName } }
  }
  return { verdict: 'ask', reason: tr('Tool without a project rule'), canRemember: true, remember: { kind: 'tool', value: toolName } }
}

/** Applies "always allow" to the permissions (returns new permissions). */
export function applyRemember(perms: ProjectPermissions, remember: NonNullable<PermissionCheck['remember']>): ProjectPermissions {
  const add = (list: string[], v: string) => (list.includes(v) ? list : [...list, v])
  switch (remember.kind) {
    case 'command':
      // Never store blanket rules for shells/interpreters/wrappers (even if an old card offers them)
      if (!remember.value || isBlanketProgram(resolveProgram(remember.value.split(' ')[0]).name)) return perms
      return { ...perms, autoAllow: add(perms.autoAllow, remember.value) }
    case 'dir':
      return { ...perms, allowedDirs: add(perms.allowedDirs, remember.value) }
    case 'tool':
      return { ...perms, allowTools: add(perms.allowTools, remember.value) }
    case 'network':
      return { ...perms, network: 'allow' }
  }
}
