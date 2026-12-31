// Recognizes MCP server configurations in pasted text or in a README: JSON (mcpServers, servers, context_servers, mcp,
// single entry), Codex TOML and commands (npx, uvx, docker run, claude mcp add …). Pure: reads text, starts nothing.
// The text is foreign content. Only names, commands, addresses and values are taken from it, in a fixed form:
// never a shell, never chained commands, never inline code, no variables that change what a program loads.
import { fillPaste, type PasteArg, type PasteArgPart, type PasteField, type PasteServer } from '@shared/connector-paste'
import { t } from '@shared/i18n'
import { connectorNameFor, privateHost } from './connector-catalog'
import { normalizeName, SECRET_NAME, secretArgIndexes, TOKEN_LIKE, urlSecretReason } from './connector-import'
import { packageSpec } from './connector-paste-pin'
import { ConfigSyntaxError, parseJsonc, parseTomlLite } from './toml-lite'

export const MAX_PASTE = 256 * 1024
const MAX_SERVERS = 30
const MAX_ARGS = 60
const MAX_VALUES = 40
const MAX_VALUE = 4000

/** An entry as it was written, before anything is checked. */
export interface RawEntry {
  name: string | null
  command: string | null
  args: string[]
  env: [string, string][]
  headers: [string, string][]
  url: string | null
  type: string
  /** VS Code: descriptions for ${input:id} */
  inputs: Map<string, string>
  /** Known from a server.json; otherwise the surrounding text decides */
  says?: Map<string, 'required' | 'optional'>
}

const entry = (p: Partial<RawEntry>): RawEntry => ({ name: null, command: null, args: [], env: [], headers: [], url: null, type: '', inputs: new Map(), ...p })

// ---------- JSON and TOML ----------

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const scalar = (v: unknown): v is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof v)
const pairs = (v: unknown): [string, string][] => (isObj(v) ? Object.entries(v).filter((e): e is [string, string] => scalar(e[1])).map(([k, x]) => [k, String(x)]) : [])
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter(scalar).map(String) : [])

const urlOf = (o: Obj): string | null => str(o.url) ?? str(o.httpUrl) ?? str(o.serverUrl)
const isEntry = (v: unknown): boolean => isObj(v) && (typeof v.command === 'string' || Array.isArray(v.command) || urlOf(v) !== null)

function fromObject(name: string | null, o: Obj, inputs: Map<string, string>): RawEntry {
  let command = Array.isArray(o.command) ? (list(o.command)[0] ?? null) : str(o.command)
  let args = Array.isArray(o.command) ? list(o.command).slice(1) : list(o.args)
  // "command": "npx -y foo" in one string
  if (command && !args.length && /^((npx|uvx|uv|docker|bunx|pipx)\s|\S+\s+-)/.test(command)) {
    const words = statements(command)[0]?.words ?? []
    command = words[0] ?? null
    args = words.slice(1)
  }
  const headers = [...pairs(o.headers), ...pairs(o.http_headers), ...pairs(o.env_http_headers).map(([k, v]): [string, string] => [k, `\${${v}}`])]
  if (typeof o.bearer_token_env_var === 'string') headers.push(['Authorization', `Bearer \${${o.bearer_token_env_var}}`])
  return entry({
    name: name ?? str(o.name),
    command,
    args,
    env: [...pairs(o.env), ...pairs(o.environment), ...list(o.env_vars).map((n): [string, string] => [n, ''])],
    headers,
    url: urlOf(o),
    type: str(o.type) ?? str(o.transport) ?? '',
    inputs
  })
}

/** Finds the servers in a parsed configuration; the wrappers of the different programs are only unpacked. */
function fromConfig(v: unknown, depth = 0, outer = new Map<string, string>()): RawEntry[] {
  if (depth > 4) return []
  if (Array.isArray(v)) return v.filter(isEntry).map((o) => fromObject(null, o as Obj, outer))
  if (!isObj(v)) return []
  const inputs = new Map(outer)
  if (Array.isArray(v.inputs)) for (const i of v.inputs) if (isObj(i) && typeof i.id === 'string') inputs.set(i.id, str(i.description) ?? '')
  const maps = ['mcpServers', 'servers', 'context_servers', 'mcp_servers'].map((k) => v[k]).filter(isObj)
  if (maps.length) return maps.flatMap((m) => Object.entries(m).filter(([, d]) => isObj(d)).map(([n, d]) => fromObject(n, d as Obj, inputs)))
  if (isEntry(v)) return [fromObject(null, v, inputs)]
  if (isObj(v.mcp)) return fromConfig(v.mcp, depth + 1, inputs)
  // "name": { … } without a wrapper; package.json has objects with an address too (repository, bugs)
  const named = (k: string, d: unknown) => isEntry(d) && isObj(d) && (d.command !== undefined || (!['repository', 'bugs', 'homepage', 'funding', 'author'].includes(k) && d.type !== 'git'))
  return Object.entries(v).filter(([k, d]) => named(k, d)).map(([n, d]) => fromObject(n, d as Obj, inputs))
}

/** JSON, also as a fragment without the outer braces ("mcpServers": { … }) as it is often printed. */
function readJson(src: string): RawEntry[] {
  const text = src.trim()
  if (!text.startsWith('"')) return fromConfig(parseJsonc(text))
  return fromConfig(parseJsonc(`{${text.replace(/,\s*$/, '')}}`))
}

const looksToml = (s: string) => /^\s*\[\s*mcp_servers\s*\./m.test(s)

// ---------- Commands ----------

interface Statement {
  words: string[]
  /** Joined with another command, redirected or with a command substitution: never taken over */
  chained: boolean
  open: boolean
}

/** Splits a shell text into words without evaluating anything. "<your key>" is a placeholder, not a redirect. */
function statements(src: string): Statement[] {
  const out: Statement[] = []
  let cur: Statement = { words: [], chained: false, open: false }
  let word: string | null = null
  const endWord = () => {
    if (word !== null) cur.words.push(word)
    word = null
  }
  const endLine = () => {
    endWord()
    if (cur.words.length) out.push(cur)
    cur = { words: [], chained: false, open: false }
  }
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') {
      const nl = /^\\[ \t]*\r?\n/.exec(src.slice(i, i + 40))
      if (nl) {
        endWord()
        i += nl[0].length
        continue
      }
      // Windows paths keep their backslashes, everything else is an escape
      const next = src[i + 1] ?? ''
      word = (word ?? '') + (/[A-Za-z0-9]/.test(next) ? '\\' + next : next)
      i += 2
    } else if (c === "'") {
      const e = src.indexOf("'", i + 1)
      if (e < 0) {
        cur.open = true
        break
      }
      word = (word ?? '') + src.slice(i + 1, e)
      i = e + 1
    } else if (c === '"') {
      i++
      word ??= ''
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && /["\\$`]/.test(src[i + 1] ?? '')) i++
        else if (src[i] === '`' || (src[i] === '$' && src[i + 1] === '(')) cur.chained = true
        word += src[i++]
      }
      if (i >= src.length) cur.open = true
      i++
    } else if (c === '\n') {
      endLine()
      i++
    } else if (/\s/.test(c)) {
      endWord()
      i++
    } else if (c === '#' && word === null) {
      while (i < src.length && src[i] !== '\n') i++
    } else if (c === '<' && /^<[A-Za-z][^<>\n]{0,80}>/.test(src.slice(i, i + 90))) {
      const m = /^<[^<>\n]+>/.exec(src.slice(i))![0]
      word = (word ?? '') + m
      i += m.length
    } else if (';|&<>`'.includes(c) || (c === '$' && src[i + 1] === '(')) {
      cur.chained = true
      endWord()
      i++
    } else {
      word = (word ?? '') + c
      i++
    }
  }
  endLine()
  return out
}

const LAUNCHERS = new Set(['npx', 'bunx', 'uvx', 'uv', 'docker', 'pipx', 'node', 'python', 'python3', 'deno', 'bun'])
const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/

/** claude mcp add …, codex mcp add …, gemini mcp add … */
function fromAdd(words: string[]): RawEntry | null {
  const e = entry({})
  const rest: string[] = []
  let i = 0
  const pair = (v: string, into: [string, string][], re: RegExp) => {
    const m = re.exec(v)
    if (m) into.push([m[1].trim(), m[2].trim()])
    return !!m
  }
  for (; i < words.length; i++) {
    const w = words[i]
    if (w === '--') {
      rest.push(...words.slice(i + 1))
      break
    }
    // After the command everything belongs to it (its own options too)
    if (rest.length >= 2 && !/^https?:\/\//i.test(rest[1])) {
      rest.push(...words.slice(i))
      break
    }
    const eq = /^(--[a-z-]+)=([\s\S]*)$/.exec(w)
    const opt = eq ? eq[1] : w
    const value = () => (eq ? eq[2] : (words[++i] ?? ''))
    if (opt === '-e' || opt === '--env') {
      pair(value(), e.env, ASSIGN)
      // "-e A=1 B=2": the option takes several
      while (!eq && ASSIGN.test(words[i + 1] ?? '')) pair(words[++i], e.env, ASSIGN)
    } else if (opt === '-H' || opt === '--header') pair(value(), e.headers, /^([^:]+):([\s\S]*)$/)
    else if (opt === '-t' || opt === '--transport') e.type = value()
    else if (opt === '--url') e.url = value()
    else if (opt === '--bearer-token-env-var') e.headers.push(['Authorization', `Bearer \${${value()}}`])
    else if (opt === '-s' || opt === '--scope' || opt === '--client-id' || opt === '--callback-port') value()
    else if (w.startsWith('-') && rest.length === 0) continue
    else rest.push(w)
  }
  e.name = rest.shift() ?? null
  if (!e.url && /^https?:\/\//i.test(rest[0] ?? '')) e.url = rest[0]
  else if (rest.length) {
    e.command = rest[0]
    e.args = rest.slice(1)
  }
  return e.name && (e.url || e.command) ? e : null
}

/** One statement → server; null = something else (npm install, cd …). */
function fromWords(all: string[]): RawEntry[] {
  let words = all[0] === '$' || all[0] === '%' ? all.slice(1) : all
  const env: [string, string][] = []
  if (words[0] === 'env') words = words.slice(1)
  for (let m = ASSIGN.exec(words[0] ?? ''); m; m = ASSIGN.exec(words[0] ?? '')) {
    env.push([m[1], m[2]])
    words = words.slice(1)
  }
  const [bin, a, b] = words
  if (!bin) return []
  if (['claude', 'codex', 'gemini'].includes(bin) && a === 'mcp') {
    if (b === 'add') {
      const e = fromAdd(words.slice(3))
      return e ? [{ ...e, env: [...env, ...e.env] }] : []
    }
    if (b === 'add-json') {
      const rest = words.slice(3)
      const at = rest.findIndex((w) => w.trim().startsWith('{'))
      const name = rest.slice(0, Math.max(at, 0)).filter((w, i, l) => !w.startsWith('-') && !/^(-s|--scope)$/.test(l[i - 1] ?? ''))[0] ?? null
      return at < 0 ? [] : readJson(rest[at]).map((e) => ({ ...e, name: name ?? e.name }))
    }
    return []
  }
  if (/^code(-insiders)?$/.test(bin) && a === '--add-mcp' && b) return readJson(b)
  const base = baseName(bin)
  if (!LAUNCHERS.has(base) && !SHELLS.has(base)) return []
  // Only running, not installing or building
  if (base === 'uv' && !(a === 'run' || a === 'tool' || a?.startsWith('-'))) return []
  if (base === 'pipx' && a !== 'run') return []
  if (base === 'docker' && !['run', 'mcp'].includes(a ?? '')) return []
  if (base === 'bun' && !['run', 'x'].includes(a ?? '') && !/\.[cm]?[jt]s$/.test(a ?? '')) return []
  if (!a) return []
  return [entry({ command: bin, args: words.slice(1), env })]
}

// ---------- Values ----------

/** Placeholder inside a value; `name` = what it calls itself. */
interface Hole {
  before: string
  after: string
  name: string
  fallback: string
}
const HOLES = [
  /<([^<>\n]{1,80})>/,
  /\$\{([^{}\n]{1,80})\}/,
  /\{\{([^{}\n]{1,80})\}\}/,
  /\{env:([^{}\n]{1,60})\}/,
  /\[([A-Z][A-Z0-9 _-]{2,60})\]/,
  // "{path/to/file}", but no JSON
  /\{([^{}"':=\n]{1,80})\}/,
  /(?<![A-Za-z0-9])((?:your|deine?[nr]?|insert|replace)[-_ ][A-Za-z0-9_ -]{1,60})/i
]
const DUMMY = /\*{4,}|^(?:x{3,}|\*{3,}|•+|\.{3}|…|change[-_ ]?me|todo|tbd|placeholder|(?:api|access|secret)?[-_ ]?(?:key|token|secret)|password|passwort)$|x{4,}|\.{3}$|…$|[-_]here$/i

export function placeholderIn(value: string): Hole | null {
  const whole = /^\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(value)
  if (whole) return { before: '', after: '', name: whole[1], fallback: '' }
  const hits = HOLES.flatMap((re) => {
    const m = re.exec(value)
    return m ? [m] : []
  }).sort((x, y) => x.index - y.index || y[0].length - x[0].length)
  const m = hits[0]
  if (m) {
    const before = value.slice(0, m.index)
    const after = value.slice(m.index + m[0].length)
    // Several placeholders in one value ("//<user>:<password>@…"): the user enters the whole value
    if (HOLES.some((re) => re.test(after))) return { before: '', after: '', name: '', fallback: '' }
    const [name, ...def] = m[1].split(':-')
    return { before, after, name: name.replace(/^(input|env):/, ''), fallback: m[0].startsWith('${') ? def.join(':-') : '' }
  }
  if (!DUMMY.test(value.trim().replace(/^(bearer|basic|token)\s+/i, ''))) return null
  const scheme = /^(bearer|basic|token)\s+/i.exec(value)
  return { before: scheme?.[0] ?? '', after: '', name: '', fallback: '' }
}

const HOME = String.raw`~(?=[/\\])|\$HOME|\$\{(?:HOME|userHome|workspaceFolder|CLAUDE_PROJECT_DIR)\}|%USERPROFILE%`
const PATHS = String.raw`/Users/[^/\s:,"']+|/home/[^/\s:,"']+|/(?:full/|absolute/|your/)?path(?:/to)?(?=[/:,\s]|$)|/absolute(?=/)|/your(?=[/_-])|[A-Za-z]:[\\/]+(?:Users|path)[\\/]+[^\\/\s,"']+`
const PATH_AT = new RegExp(String.raw`(^|[=:,])((?:${HOME}|${PATHS})(?:[/\\][^\s:,"']*)?)`, 'gi')

/** Paths that belong to somebody's computer (home folder, /path/to …), in the order in which they occur. */
export function foreignPaths(value: string): string[] {
  // A value that is one path may contain spaces
  if (new RegExp(`^(?:${HOME}|${PATHS})`, 'i').test(value) && !/[:,=]/.test(value.slice(2))) return [value]
  return [...value.matchAll(PATH_AT)].map((m) => m[2])
}

const pathKind = (p: string): 'file' | 'folder' => (/[^/\\]\.[A-Za-z0-9]{1,5}$/.test(p) ? 'file' : 'folder')

/** AUTH_COMMAND, EXTRA_ARGS …: the value is a program or its options, so it is never taken over unseen. */
const STEERS = /(^|[_-])(command|cmd|exec|program|process|script|helper|plugin|module|provider|hook|loader|extension|browser|editor|pager|shell|proxy|args|arguments|flags|options|opts)$/i
const isSecretName = (n: string) =>
  (SECRET_NAME.test(n) || /(key|passphrase|passcode|(^|[_-])(pat|pass|pw|creds|sig|signature))$/i.test(n) || /[a-z]Pass$/.test(n)) && !/[-_](url|uri|host|path|file|dir|type|method|mode|enabled|port)$/i.test(n) && !STEERS.test(n)
const secretOption = (o: string) => isSecretName(o) || /^(-k|--?(pass|pwd|pw|auth))$/i.test(o)
const TOKEN_VALUE = (v: string) => secretArgIndexes([v]).length > 0
const looksRandom = (v: string) => /^[A-Za-z0-9_-]{20,}$/.test(v) && /[A-Za-z]/.test(v) && (v.match(/\d/g)?.length ?? 0) >= 3
/** Sign-in inside an address, also behind "jdbc:" or an option; for http a token alone counts too. */
const URL_LOGIN = /(?:^|[\s"'=:,;])(?:[a-z][a-z0-9+.-]*:\/\/[^\s/@?#]*:[^\s/@]+@|https?:\/\/[^\s/@?#]+@)/i
/** Key inside a longer value: "host=db password=…", "Server=x;Password=…", {"apiKey":"…"}, "npx x --api-key …" */
const EMBEDDED_KEY =
  /(?:^|[\s;,&?])(?:[\w-]*(?:password|passwd|pwd|passphrase|secret|token|api[-_]?key)|account ?key|shared ?access ?(?:key|signature)|(?:[\w-]*[_-])?sig(?:nature)?)\s*[=:]\s*[^\s;]|(?:^|\s)--?[\w-]*(?:password|passwd|passphrase|secret|token|api[-_]?key)\s+[^\s-]|["'][^"']*(?:password|passwd|passphrase|secret|token|credential|(?:api|access|private|secret|account|auth)[-_]?key)["']\s*:\s*["'][^"']/i
/** A placeholder in the place of the key is none: it becomes a field of its own. */
const embedsKey = (v: string) => EMBEDDED_KEY.test(HOLES.reduce((s, re) => s.replace(new RegExp(re.source, `${re.flags}g`), ''), v))
const hidesKey = (v: string) => URL_LOGIN.test(v) || embedsKey(v)

/** Variables that decide which code a program loads or where it loads it from. */
const LOADER_ENV =
  /^(PATH|ENV|HOME|USERPROFILE|XDG_.*|IFS|SHELL|BASH_ENV|NODE_(OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED|REPL_EXTERNAL_MODULE)|LD_.*|DYLD_.*|PYTHON(?!(UNBUFFERED|IOENCODING|UTF8|DONTWRITEBYTECODE)$).*|VIRTUAL_ENV|PERL5?(OPT|LIB|DB)|RUBY(OPT|LIB)|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|JAVA_HOME|CLASSPATH|DOTNET_STARTUP_HOOKS|OPENSSL_(CONF|MODULES|ENGINES)|SSL_CERT_(FILE|DIR)|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|GIT_.*|SSH_.*|NPM_CONFIG_.*|UV_.*|PIP_.*|PIPX_.*|BUN_.*|DENO_.*|TSX_.*|TS_NODE_.*|COREPACK_.*|YARN_.*|PNPM_.*|DOCKER_.*|ELECTRON_.*)$/i
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
/** Control characters, line breaks, invisible, unassigned and direction-changing characters, unusual spaces: the display would lie about the command. */
export const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\u00a0\u115f\u1160\u1680\u2000-\u200a\u202f\u205f\u2800\u3000\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u

const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'cmd', 'powershell', 'pwsh', 'wsl'])
const NEVER = new Set(['sudo', 'su', 'doas', 'eval', 'exec', 'source', 'curl', 'wget', 'osascript', 'open', 'ssh', 'scp', 'nc', 'rm', 'xargs', 'nohup', 'perl', 'ruby', 'php', 'awk', 'launchctl', 'busybox', 'env', 'timeout', 'gtimeout', 'nice', 'time', 'arch', 'chroot', 'stdbuf', 'setsid', 'caffeinate', 'script', 'expect', 'parallel', 'watch', 'command', 'find', 'make', 'socat', 'lua', 'tclsh', 'cross-env', 'cross-env-shell', 'shx', 'zx', 'concurrently'])
const baseName = (c: string) => (c.split(/[/\\]/).pop() ?? c).toLowerCase().replace(/\.(exe|cmd|bat)$/, '')

/** Options in front of the package or script that are known to stand alone or to take a separate value. */
const ALONE = /^(-y|--yes|-q|--quiet|-s|--silent|--no-[\w-]+|--prefer-(online|offline)|--offline|--bun|--isolated|--refresh|--enable-source-maps|--experimental-(strip-types|transform-types|vm-modules|sqlite|fetch|websocket|wasm-modules|json-modules)|-A|--allow-(all|net|read|write|env|run|sys|ffi)|-u|-B|-E|-I|-O|-OO|-S|--)$/
const VALUED = /^(-p|--package|--from|--spec|--with|--with-editable|--with-requirements|--python|--directory|--project|--registry|--userconfig|--cache|--cache-dir|--prefix|-w|--workspace|--index|--index-url|--default-index|--extra-index-url|-i|--find-links|-f|--env-file|--extra|--group)$/

/** Position of the first word that is no option: the package, script or program; -1 = none. `sure`: no unknown option in front. */
function firstWord(args: string[]): { at: number; sure: boolean } {
  let sure = true
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('-')) return { at: i, sure }
    if (args[i] === '-m') return { at: i + 1 < args.length ? i + 1 : -1, sure }
    if (VALUED.test(args[i])) i++
    else if (!args[i].includes('=') && !ALONE.test(args[i])) sure = false
  }
  return { at: -1, sure }
}

/** Take the options of node, also the ones for inline code */
const NODES = ['node', 'nodejs', 'tsx', 'ts-node']
const RUNNERS = new Set(['npx', 'bunx', 'uvx', 'pipx', 'uv', 'npm', 'pnpm', 'yarn', 'bun'])
/** Position of the last argument that decides which code runs; everything behind it belongs to the server. */
function programEnd(command: string, args: string[]): number {
  const base = baseName(command)
  if (base === 'docker') return packageSpec('docker', args)?.argIndex ?? args.length
  if (!RUNNERS.has(base) && ![...NODES, 'deno'].includes(base) && !/^python[\d.]*$/.test(base)) return -1
  const sub = firstWord(args).at
  const from = sub >= 0 && /^(run|exec|dlx|x|tool)$/.test(args[sub]) && ['uv', 'pipx', 'npm', 'pnpm', 'yarn', 'bun', 'deno'].includes(base) ? sub + (args[sub] === 'tool' ? 2 : 1) : 0
  const { at, sure } = firstWord(args.slice(from))
  // An unknown option may take the next word as its value: then nothing counts as belonging to the server
  return at < 0 || !sure ? args.length : from + at
}

const REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

/** Is the reference at this place the value of a key option, a key header or a key parameter, and nothing around it? */
function keyPlace(text: string, at: number, ref: string, prev: string): boolean {
  const before = text.slice(0, at)
  const after = text.slice(at + ref.length)
  const query = /^(?:-{1,2}[\w-]+=)?https?:\/\/\S*[?&#]([^=&#\s]+)=$/i.exec(before)
  if (query) return (isSecretName(query[1]) || query[1].toLowerCase() === 'key') && !/\s/.test(after)
  if (after) return false
  if (!before) return secretOption(prev)
  const header = /^(--header=|-H=?)?([\w-]+):\s*(?:(?:bearer|basic|token)\s+)?$/i.exec(before)
  if (header) return (!!header[1] || /^(--header|-H)$/.test(prev)) && (isSecretName(header[2]) || /^(authorization|cookie)$/i.test(header[2]))
  const option = /^(-{0,2}[\w-]+)=$/.exec(before)
  return !!option && secretOption(option[1])
}

/**
 * ${NAME} is replaced at the start. One that only comes about by filling in a field was not part of the recognized command
 * and would bring in a hidden value nobody saw there.
 */
export function strayReference(args: PasteArg[], valueOf: (fieldId: string) => string): boolean {
  const count = (s: string) => s.match(REF)?.length ?? 0
  return args.some((a) => count(a.parts.map((p) => ('text' in p ? p.text : valueOf(p.field))).join('')) !== a.parts.reduce((n, p) => n + ('text' in p ? count(p.text) : 0), 0))
}

/** A key typed into an ordinary field: it would end up readable in the stored command. Long IDs are none. */
export const looksLikeKey = (v: string): boolean => TOKEN_LIKE.test(v) || hidesKey(v)

/** Reason why this command is not taken over; null = fine. Checked when reading and again with the filled-in fields. */
export function refuse(command: string, args: string[]): string | null {
  const base = baseName(command)
  const hint = () => t('Only the command of the server itself is taken over.')
  if (SHELLS.has(base) || NEVER.has(base)) return t('Starts “{command}”, which can run anything. {hint}', { command: base, hint: hint() })
  const end = programEnd(command, args)
  const own = args.slice(0, Math.max(0, end))
  const has = (re: RegExp) => own.some((a) => re.test(a))
  const inline =
    (['npx', 'bunx', 'npm', 'pnpm', 'yarn'].includes(base) && has(/^(-c|--call|--shell-mode|--node-options|--script-shell|--shell)(=|$)/)) ||
    (NODES.includes(base) && has(/^(-[a-z]*[epr]|--(eval|print|require|import|loader|experimental-loader|experimental-config-file|env-file|env-file-if-exists))(=|$)/)) ||
    (/^python[\d.]*$/.test(base) && has(/^-[a-zA-Z]*c/)) ||
    (base === 'bun' && has(/^(-e|--eval|-p|--print|-r|--preload)(=|$)/)) ||
    (base === 'deno' && args.slice(0, end + 1).includes('eval')) ||
    // The value of an encrypted variable is not visible: it must never decide what is started. ${HOME} never is one (LOADER_ENV)
    args.slice(0, end + 1).some((a) => /\$\{(?!HOME\})[A-Za-z_][A-Za-z0-9_]*\}/.test(a)) ||
    /\$\{/.test(command)
  if (inline) return t('Contains program code or changes how code is loaded. {hint}', { hint: hint() })
  // npx -p x sh …, uv run bash …: the program behind it counts as well
  const inner = RUNNERS.has(base) ? args[end] : undefined
  // Not for @scope/name, owner/repo and addresses
  if (inner && (!/[/\\]/.test(inner) || /^([/~.]|[A-Za-z]:)/.test(inner))) {
    const why = refuse(/[/\\]/.test(inner) ? inner : inner.replace(/(@|==).*$/, ''), args.slice(end + 1))
    if (why) return why
  }
  if (command.includes('/') && !/^([~/]|[A-Za-z]:|\$)/.test(command)) return t('Relative command path: cannot run without a working folder')
  return null
}

function riskWarnings(command: string, args: string[]): string[] {
  const out: string[] = []
  const base = baseName(command)
  if (['npx', 'bunx', 'uvx', 'uv', 'pipx'].includes(base) && args.slice(0, programEnd(command, args)).some((a) => /^(--((@[\w.-]+:)?registry|index|index-url|extra-index-url|default-index|find-links|userconfig)(=|$)|-[if]$)/.test(a)))
    out.push(t('Loads the package from a different source than usual. Only continue if you know it.'))
  if (base === 'docker') {
    const line = args.join(' ')
    if (/--privileged|docker\.sock|--(cap-add|device|security-opt)\b|--(pid|userns|ipc)[= ]host|(^| )(-[a-zA-Z]*v|--volume)[= ]?\/[./]*:|(src|source)=\/[./]*(,| |$)/.test(line)) out.push(t('The container gets full access to this computer.'))
    else if (/--(network|net)[= ]host/.test(line)) out.push(t('The container uses the network of this computer directly.'))
  }
  return out
}

// ---------- Docker ----------

/** Values out of "-e NAME=value" into the encrypted variables, no terminal, always with an open input. */
function tidyDocker(args: string[], env: [string, string][]): { args: string[]; background: boolean } {
  if (args[0] !== 'run') return { args, background: false }
  const image = packageSpec('docker', args)?.argIndex ?? args.length
  const own: string[] = []
  let background = false
  for (let i = 1; i < image; i++) {
    const eq = /^(--env)=([\s\S]*)$/.exec(args[i])
    if (args[i] === '-e' || args[i] === '--env' || eq) {
      const v = eq ? eq[2] : (args[++i] ?? '')
      const m = ASSIGN.exec(v)
      const key = m ? m[1] : v
      if (m) env.push([key, m[2]])
      else if (!env.some(([k]) => k === key)) env.push([key, ''])
      own.push('-e', key)
    } else if (/^-[a-z]+$/.test(args[i]) && /^-[dit]+$/.test(args[i])) background ||= args[i].includes('d')
    else if (['--interactive', '--tty', '--rm'].includes(args[i])) continue
    else if (args[i] === '--detach') background = true
    else own.push(args[i])
  }
  return { args: ['run', '-i', '--rm', ...own, ...args.slice(image)], background }
}

// ---------- Entry → preview ----------

const LOCAL_ADDRESS = 'This server has to be running on this computer or in your network already.'

export interface ParseContext {
  /** Text comes from the internet (README): its values are examples and never taken over as secrets or paths. */
  foreign: boolean
  /** Surrounding text, for "optional"/"required" next to a name */
  doc: string
  /** Does this path exist here? Only asked for the user's own text. */
  exists: (path: string) => boolean
  taken: Set<string>
}

/** What a table row or sentence in the README says about a variable. */
export function docSays(doc: string, name: string): 'required' | 'optional' | null {
  if (!doc) return null
  const word = new RegExp(`(?<![A-Za-z0-9_])${name.replace(/[^A-Za-z0-9_]/g, '\\$&')}(?![A-Za-z0-9_])`)
  for (const line of doc.split('\n')) {
    if (line.length > 2000 || !word.test(line)) continue
    if (/\boptional\b|\bnot required\b|\bnicht (nötig|erforderlich)\b/i.test(line)) return 'optional'
    if (/\brequired\b|\bmandatory\b|\berforderlich\b|\bpflicht\b/i.test(line)) return 'required'
    const cells = line.trim().startsWith('|') ? line.split('|').map((c) => c.replace(/[*_`\s]/g, '').toLowerCase()) : []
    if (cells.some((c) => ['no', 'nein', '❌'].includes(c))) return 'optional'
    if (cells.some((c) => ['yes', 'ja', '✅', '✓'].includes(c))) return 'required'
  }
  return null
}

/** Values from the text that look like real secrets, by field ID; they stay in the main process. */
export type KeptSecrets = Map<string, string>
export interface Prepared {
  server: PasteServer
  secrets: KeptSecrets
}

export const labelFor = (command: string): string => {
  const base = baseName(command)
  return base === 'docker' ? 'Docker' : ['node', 'python', 'python3', 'deno', 'bun'].includes(base) || (base === 'uv') ? t('Local program') : base
}

export function prepare(raw: RawEntry, ctx: ParseContext): Prepared {
  const secrets: KeptSecrets = new Map()
  const fields: PasteField[] = []
  const warnings: string[] = []
  let unsupported: string | null = null
  const no = (why: string) => (unsupported ??= why)
  /** Same example path in several places (Docker: folder and variable) = one field */
  const pathField = new Map<string, string>()

  const add = (f: Omit<PasteField, 'around' | 'hint' | 'default' | 'hasValue'> & Partial<PasteField>): PasteField => {
    const full: PasteField = { around: ['', ''], hint: '', default: '', hasValue: false, ...f }
    fields.push(full)
    return full
  }
  /** Known path: suggest it. Foreign one: empty, the example only as a hint. */
  const addPath = (id: string, name: string, target: PasteField['target'], path: string, required: boolean) => {
    const known = !ctx.foreign && ctx.exists(path)
    pathField.set(path, id)
    return add({ id, name, target, kind: pathKind(path), required, default: known ? path : '', hint: known ? '' : t('Example: {path}', { path }) })
  }
  const addValue = (target: 'env' | 'header', key: string, value: string) => {
    const id = `${target}:${key}`
    if (fields.some((f) => f.id === id)) return
    const says = raw.says?.get(key) ?? docSays(ctx.doc, key)
    if (target === 'env' && foreignPaths(value)[0] === value) return void addPath(id, key, target, value, says === 'required')
    // A whole JSON object in one variable is entered as a whole
    const hole = /^\s*\{\s*"/.test(value) ? null : placeholderIn(value)
    const secret = isSecretName(key) || TOKEN_VALUE(value) || hidesKey(value) || /(^|[\s":])(bearer|basic)\s+\S/i.test(value)
    const base = { id, name: key, target, kind: secret ? ('secret' as const) : ('text' as const) }
    if (hole) add({ ...base, required: says !== 'optional' && !hole.fallback, default: secret ? '' : hole.fallback, around: [hole.before, hole.after], hint: inputHint(raw, hole.name) })
    else if (!secret) add({ ...base, required: says === 'required' || (!value && says !== 'optional' && target === 'header'), default: value })
    // An example is no secret of the user, whatever it looks like
    else if (ctx.foreign || !value || STEERS.test(key)) add({ ...base, required: says !== 'optional', around: [/^(bearer|basic|token)\s+/i.exec(value)?.[0] ?? '', ''] })
    else {
      add({ ...base, required: true, hasValue: true })
      secrets.set(id, value)
    }
  }

  const everything = [raw.name ?? '', raw.command ?? '', raw.url ?? '', ...raw.args, ...raw.env.flat(), ...raw.headers.flat()]
  if (everything.some((v) => HIDDEN.test(v))) no(t('Contains invisible characters or line breaks. Please enter it by hand.'))
  if (raw.args.length > MAX_ARGS || raw.env.length > MAX_VALUES || raw.headers.length > MAX_VALUES || everything.some((v) => v.length > MAX_VALUE)) no(t('This entry is too large.'))

  const transport: PasteServer['transport'] = raw.command ? 'stdio' : raw.type === 'sse' || /\/sse\/?(\?.*)?$/i.test(raw.url ?? '') ? 'sse' : 'http'
  let command = raw.command?.trim() ?? null
  let args = raw.args
  const parts: PasteArg[] = []
  let label = t('Remote server')
  let derived = raw.name ?? ''

  if (unsupported) {
    // Nothing of it is processed or displayed further
    command = command === null ? null : '?'
    args = []
  } else if (transport !== 'stdio') {
    const url = raw.url ?? ''
    if (!/^https?:\/\//i.test(url)) no(t('Only http and https URLs'))
    else if (urlSecretReason(url)) no(t('{reason}: would be stored in plain text in the database', { reason: urlSecretReason(url)! }))
    else if ([...new URL(url).searchParams.keys()].some((k) => /^(sig|signature)$/i.test(k))) no(t('{reason}: would be stored in plain text in the database', { reason: t('Parameter “{name}” in the URL', { name: 'sig' }) }))
    else if (placeholderIn(url)) no(t('The address contains placeholders. Please enter it by hand.'))
    else if (privateHost(new URL(url).hostname)) warnings.push(t(LOCAL_ADDRESS))
    // Some providers (Zapier …) only hand out addresses with the key in the path
    if (!unsupported && new URL(url).pathname.split('/').some((p) => TOKEN_VALUE(p) || looksRandom(p))) warnings.push(t('The address seems to contain a key. It is stored readable on this device.'))
    for (const [k, v] of raw.headers) if (HEADER_NAME.test(k)) addValue('header', k, v)
    if (!derived && !unsupported) derived = new URL(url).hostname.split('.').filter((p) => !['mcp', 'api', 'www', 'com', 'io', 'dev', 'ai', 'app', 'net', 'org', 'de'].includes(p))[0] ?? 'server'
  } else {
    // Windows examples wrap the command: cmd /c npx …
    if (baseName(command!) === 'cmd' && /^\/c$/i.test(args[0] ?? '') && args[1]) [command, args] = [args[1], args.slice(2)]
    const base = baseName(command!)
    if (['npx', 'bunx', 'uvx', 'uv', 'docker', 'pipx', 'node'].includes(base) && !/[/\\]/.test(command!)) command = base
    const env: [string, string][] = [...raw.env]
    if (base === 'docker') {
      if (!['run', 'mcp'].includes(args[0] ?? '')) no(t('Only “docker run” is taken over.'))
      const tidy = tidyDocker(args, env)
      args = tidy.args
      if (tidy.background) no(t('This container runs in the background. Start it yourself and enter its address.'))
    }
    // Without -y npx may ask a question nobody can answer
    if (base === 'npx' && !args.some((a) => a === '-y' || a === '--yes')) args = ['-y', ...args]
    if (args.some((a) => /^git\+https?:\/\/[^/\s]*@/i.test(a))) no(t('The package address contains credentials. Use the address without them; access works through your Git sign-in.'))
    const dropped = env.filter(([k]) => !ENV_NAME.test(k) || LOADER_ENV.test(k)).map(([k]) => k)
    if (dropped.length) {
      warnings.push(t('Left out because it changes how programs are loaded: {names}', { names: [...new Set(dropped)].join(', ') }))
      args = args.filter((a, i) => !(a === '-e' && dropped.includes(args[i + 1])) && !(args[i - 1] === '-e' && dropped.includes(a)))
    }
    for (const [k, v] of env) if (!dropped.includes(k)) addValue('env', k, v)
    if (!unsupported) {
      const spec = packageSpec(command!, args)
      label = labelFor(command!)
      if (!derived) derived = spec?.name ?? args.find((a) => /mcp/i.test(a)) ?? base
      const found = argParts(args, spec?.argIndex ?? -1, base)
      found.forEach((a, i) => hideKeys(a.parts.map((p) => ('text' in p ? p.text : '?')).join(''), args[i - 1] ?? ''))
      parts.push(...found.map(visibleValues))
      parts.forEach((a, i) => dropHidden(a.parts.map((p) => ('text' in p ? p.text : '?')).join(''), args[i - 1] ?? ''))
      // What would start with the suggested values
      const filled = fillPaste({ command, args: parts, fields, transport, url: null, pin: null } as unknown as PasteServer, {}, false).args
      const why = refuse(command!, filled)
      if (why) no(why)
      // Paths (${HOME}/…) are only resolved when saving and checked again there
      const suggested = (id: string) => fields.find((f) => f.id === id && f.kind !== 'folder' && f.kind !== 'file')?.default ?? ''
      if (strayReference(parts, suggested)) no(t('Contains program code or changes how code is loaded. {hint}', { hint: t('Only the command of the server itself is taken over.') }))
      warnings.push(...riskWarnings(command!, filled))
      if (foreignPaths(command!).length && (ctx.foreign || !ctx.exists(command!))) no(t('The command is on somebody else’s computer ({path}). Please enter it by hand.', { path: command! }))
    }
  }

  /**
   * A hidden value from the text is only kept where a key belongs (--api-key …, a header, a database address). Anywhere
   * else it could be an option or a script nobody sees: then the user enters it.
   */
  function dropHidden(text: string, prev: string): void {
    for (const m of text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
      const f = fields.find((x) => x.id === `env:${m[1]}`)
      const value = secrets.get(`env:${m[1]}`)
      if (!f || value === undefined) continue
      const keyHere = keyPlace(text, m.index, m[0], prev) || (m[0] === text && prev === '-t')
      const database = m[0] === text && /^(postgres(ql)?|mysql|mariadb|mssql|mongodb(\+srv)?|rediss?|amqps?):\/\//i.test(value)
      if ((keyHere || database) && !/^-|\s|\$\{/.test(value.replace(/^(bearer|basic|token)\s+/i, ''))) continue
      f.hasValue = false
      secrets.delete(f.id)
    }
  }

  /** Behind --api-key, in a key header or as a password in an address, a variable is a key, whatever its name is. */
  function hideKeys(text: string, prev: string): void {
    for (const m of text.matchAll(REF)) {
      const f = fields.find((x) => x.id === `env:${m[1]}`)
      if (!f || f.kind === 'secret') continue
      const before = text.slice(0, m.index)
      const alone = `${before}x9${text.slice(m.index + m[0].length)}`.replace(REF, '')
      const option = /(?:^|\s)(-{1,2}[\w-]+)\s+$/.exec(before)?.[1]
      if (!keyPlace(text, m.index, m[0], prev) && !hidesKey(alone) && !(option && secretOption(option))) continue
      f.kind = 'secret'
      f.required = true
      if (f.default && !ctx.foreign) {
        f.hasValue = true
        secrets.set(f.id, f.default)
      }
      f.default = ''
    }
  }

  /** ${NAME} of a variable that is no secret: its value belongs into the displayed command. */
  function visibleValues(a: PasteArg): PasteArg {
    const split = (text: string): PasteArgPart[] =>
      text
        .split(/(\$\{[A-Za-z_][A-Za-z0-9_]*\})/)
        .filter(Boolean)
        .map((piece) => {
          const f = piece.startsWith('${') ? fields.find((x) => x.id === `env:${piece.slice(2, -1)}`) : undefined
          return f && f.kind !== 'secret' ? { field: f.id } : { text: piece }
        })
    return { ...a, parts: a.parts.flatMap((p) => ('text' in p ? split(p.text) : [p])) }
  }

  /** Arguments with holes: secrets become encrypted variables (${NAME} is replaced at the start), example paths fields. */
  function argParts(list: string[], pkg: number, base: string): PasteArg[] {
    const secretAt = new Set(secretArgIndexes(list))
    let n = 0
    let pathsBefore = 0
    const secretRef = (wanted: string, value: string): string => {
      const stem = wanted.replace(/^-+/, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^(\d)/, '_$1').toUpperCase() || 'SECRET'
      const real = !ctx.foreign && !!value && !placeholderIn(value)
      let name = stem
      // The same name with a different value (variable and argument) is a different secret
      for (let k = 2; real && secrets.has(`env:${name}`) && secrets.get(`env:${name}`) !== value; k++) name = `${stem}_${k}`
      addValue('env', name, real ? value : '')
      const f = fields.find((x) => x.id === `env:${name}`)!
      f.kind = 'secret'
      f.required = true
      if (real && !f.hasValue) {
        f.hasValue = true
        f.default = ''
        secrets.set(f.id, value)
      }
      return `\${${name}}`
    }
    /** ?api_key=… inside an address */
    const urlSecrets = (v: string) =>
      /^(-{1,2}[\w-]+=)?https?:\/\//i.test(v)
        ? v.replace(/([?&#])([^=&#]+)=([^&#]*)/g, (all, sep: string, key: string, value: string) => ((isSecretName(key) || key.toLowerCase() === 'key') && !value.includes('${') ? `${sep}${key}=${secretRef(key, value)}` : all))
        : v
    return list.map((arg, i): PasteArg => {
      const plain = (text: string): PasteArg => ({ parts: [{ text }] })
      const prev = list[i - 1] ?? ''
      const containerArg = base === 'docker' && i > pkg
      // Docker's own options: "-v token:/data" and "--user 1000:1000" are no keys
      const own = base !== 'docker' || containerArg
      if (i === pkg || (base === 'docker' && prev === '-e')) {
        if (i === pkg && /^(git\+)?https?:/i.test(arg) && urlSecretReason(arg.replace(/^git\+/i, ''))) no(t('The package address contains credentials. Use the address without them; access works through your Git sign-in.'))
        return plain(arg)
      }
      const a = urlSecrets(arg)
      // ${NAME} inside an argument: becomes a variable of the connector
      if (/\$\{(?:input:|env:)?[A-Za-z_][A-Za-z0-9_-]*\}/.test(a) && !foreignPaths(a).length) {
        return plain(
          a.replace(/\$\{(?:input:|env:)?([A-Za-z_][A-Za-z0-9_-]*)\}/g, (all, wanted: string) => {
            const name = wanted.replace(/-/g, '_')
            addValue('env', name, a === all ? all : '')
            const f = fields.find((x) => x.id === `env:${name}`)
            if (f) f.required = true
            return `\${${name}}`
          })
        )
      }
      const header = /^(--header|-H)$/.test(prev) ? /^()([^:]+):\s*([\s\S]+)$/.exec(a) : /^(--header=|-H=?)([^:=]+):\s*([\s\S]+)$/.exec(a)
      if (header && (isSecretName(header[2]) || /^cookie$/i.test(header[2]) || TOKEN_VALUE(header[3]) || /^(bearer|basic|token)\s/i.test(header[3]))) {
        const scheme = /^(bearer|basic|token)\s+/i.exec(header[3])?.[0] ?? ''
        return plain(`${header[1]}${header[2]}: ${scheme}${secretRef(header[2], header[3].slice(scheme.length))}`)
      }
      const eq = /^(-{0,2}[A-Za-z_][A-Za-z0-9_-]*)=([\s\S]+)$/.exec(a)
      if (eq && (secretOption(eq[1]) || TOKEN_VALUE(eq[2]) || looksRandom(eq[2]) || URL_LOGIN.test(eq[2]) || (eq[1].startsWith('-') && embedsKey(eq[2]))) && !foreignPaths(eq[2]).length) return plain(`${eq[1]}=${secretRef(eq[1], eq[2])}`)
      if (!a.startsWith('-') && ((/^-/.test(prev) && (secretOption(prev) || (prev === '-t' && /^(?=.*\d)[\w-]{8,}$/.test(a)))) || secretAt.has(i) || URL_LOGIN.test(a) || (own && embedsKey(a)) || (/^(--user|--basic-auth)$/.test(prev) && own && /^[^:]+:./.test(a)) || looksRandom(a)) && !foreignPaths(a).length)
        return plain(secretRef(prev === '-k' ? 'KEY' : /^-/.test(prev) && !ALONE.test(prev) ? prev : URL_LOGIN.test(a) ? 'CONNECTION_URL' : 'SECRET', a))
      if (containerArg) return holeArg(a)

      const mount = /^(-v|--volume|--mount)$/.test(prev) || /^(-v|--volume|--mount)=/.test(a)
      // In a mount only the first path is on this computer, the second one in the container (unless it is the same)
      const found = [...new Set(foreignPaths(a))].slice(0, mount ? 1 : undefined)
      if (!found.length) return holeArg(a)
      const option = /^-/.test(prev) && prev !== '-y'
      const positional = !option && !a.startsWith('-')
      let segs: PasteArgPart[] = [{ text: a }]
      let linkedOptional = false
      for (const p of found) {
        let id = pathField.get(p)
        if (id) linkedOptional ||= !fields.find((f) => f.id === id)!.required
        else {
          id = `arg:${n++}`
          // Several folders or mounts in a row: one is enough
          const more = (positional || mount) && pathsBefore > 0
          addPath(id, mount || positional ? (pathKind(p) === 'file' ? t('File', undefined, 'path') : t('Folder')) : /^-/.test(a) ? a.replace(/=[\s\S]*$/, '') : prev, 'arg', p, !more)
          linkedOptional ||= more
        }
        const ref = id
        // Only where the path starts, not inside a longer one (dst=/projects/path/to …)
        const cut = (text: string): PasteArgPart[] => {
          for (let k = text.indexOf(p); k >= 0; k = text.indexOf(p, k + 1))
            if (k === 0 || /[=:,{]/.test(text[k - 1])) return [{ text: text.slice(0, k) }, { field: ref }, ...cut(text.slice(k + p.length))]
          return [{ text }]
        }
        segs = segs.flatMap((s) => ('text' in s ? cut(s.text) : [s])).filter((s) => !('text' in s) || s.text)
      }
      if (positional || mount) pathsBefore++
      return { parts: segs, ...(option && linkedOptional ? { withPrevious: true } : {}) }

      function holeArg(v: string): PasteArg {
        const hole = placeholderIn(v)
        if (!hole) return plain(v)
        // <API_KEY>, sk-…: a key, wherever it stands; also "password=<value>"
        if (isSecretName(hole.name || v) || (own && !!hole.before && hidesKey(`${hole.before}x9${hole.after}`)) || /^(sk|pk|gh[a-z]|xox[a-z]|key|token)[-_]/i.test(v)) return plain(`${hole.before}${secretRef(hole.name || 'SECRET', '')}${hole.after}`)
        const f = add({ id: `arg:${n++}`, name: hole.name || (/^-/.test(prev) ? prev : v), target: 'arg', kind: 'text', required: true, default: hole.fallback, hint: inputHint(raw, hole.name) })
        return { parts: [{ text: hole.before }, { field: f.id }, { text: hole.after }].filter((s) => !('text' in s) || s.text) }
      }
    })
  }

  if (parts.some((a) => a.parts.some((p) => 'field' in p && fields.find((f) => f.id === p.field)?.kind === 'file')) && label === t('Local program')) warnings.push(t('Needs a copy of the project on this computer.'))
  const base = raw.name ? normalizeName(raw.name) : connectorNameFor(plainName(derived), new Set())
  let name = base
  for (let k = 2; ctx.taken.has(name); k++) name = `${base}-${k}`
  return { server: { id: '', name, label, transport, url: unsupported ? null : raw.url, command, args: unsupported ? [] : parts, fields, warnings, unsupported, pin: null }, secrets }
}

/** Name from a package or image: "@acme/mcp" → acme, "ghcr.io/x/foo-mcp" → foo-mcp. */
function plainName(pkg: string): string {
  const words = pkg.replace(/^@/, '').replace(/\.git$/, '').replace(/\[.*$/, '').split('/')
  const last = words.at(-1)!
  return /^(mcp|server|mcp-server)$/i.test(last) && words.length > 1 ? words.at(-2)! : last
}

const inputHint = (raw: RawEntry, id: string): string => (raw.inputs.get(id) ?? '').slice(0, 160)

// ---------- Whole texts ----------

/** Text pasted by the user. Throws an understandable error if nothing can be read. */
export function readPasted(text: string): RawEntry[] {
  const src = text.trim().replace(/^```[a-z]*\s*\n([\s\S]*?)\n?```$/i, '$1').trim()
  if (src.length > MAX_PASTE) throw new Error(t('The text is too long.'))
  if (/^[{["]/.test(src) && !looksToml(src)) {
    let found: RawEntry[]
    try {
      found = readJson(src)
    } catch (err) {
      if (err instanceof ConfigSyntaxError) throw new Error(t('The JSON has an error in line {line}, column {column}.', { line: err.line, column: err.column }))
      throw err
    }
    if (!found.length) throw new Error(t('No MCP server found in this JSON.'))
    return found.slice(0, MAX_SERVERS)
  }
  if (looksToml(src)) {
    try {
      return fromConfig(parseTomlLite(src)).slice(0, MAX_SERVERS)
    } catch (err) {
      if (err instanceof ConfigSyntaxError) throw new Error(t('The TOML has an error in line {line}, column {column}.', { line: err.line, column: err.column }))
      throw err
    }
  }
  const all = statements(src)
  const found = all.flatMap((s) => (s.chained || s.open ? [] : fromWords(s.words)))
  if (found.length) return found.slice(0, MAX_SERVERS)
  if (all.some((s) => s.chained)) throw new Error(t('Several commands are joined here. Paste only the command that starts the server.'))
  if (all.some((s) => s.open)) throw new Error(t('A quotation mark is not closed.'))
  throw new Error(t('Nothing recognized. Paste a GitHub, npm or PyPI link, a JSON or TOML block, a command such as “npx -y …” or the address of an MCP server.'))
}

/** Configurations in a README. Broken or unrelated blocks are skipped; commands only count if there is nothing better. */
export function readDocument(doc: string): RawEntry[] {
  const configs: RawEntry[] = []
  const adds: RawEntry[] = []
  const commands: RawEntry[] = []
  for (const m of doc.slice(0, 1024 * 1024).matchAll(/^[ \t>]*(`{3,}|~{3,})[ \t]*([\w+-]*)[^\n]*\n([\s\S]*?)^[ \t>]*\1/gm)) {
    const body = m[3].trim()
    if (!body || body.length > 40_000) continue
    try {
      if (looksToml(body)) configs.push(...fromConfig(parseTomlLite(body)))
      else if (/^[{["]/.test(body)) configs.push(...readJson(body))
      else if (!m[2] || /^(ba|z)?sh$|^(shell|console|terminal|cmd|text)$/i.test(m[2]))
        for (const s of statements(body)) {
          if (s.chained || s.open) continue
          const tool = /^(claude|codex|gemini|code|code-insiders)$/.test(s.words[0] ?? '')
          ;(tool ? adds : commands).push(...fromWords(s.words))
        }
    } catch {
      /* not a complete block: skip it */
    }
  }
  // Helper programs that are often shown next to it are not the server
  const helper = (e: RawEntry) => e.args.some((a) => /^(@modelcontextprotocol\/inspector|@smithery\/cli|skills|add-mcp|mcp-add|install-mcp)(@|$)/.test(a))
  const good = [...configs, ...adds].filter((e) => !helper(e))
  return (good.length ? good : commands.filter((e) => !helper(e) && e.args.some((a) => /mcp/i.test(a)))).slice(0, 60)
}

/** Same start several times (one block per program): keep the most complete one. Local copies and refused entries last. */
export function distinct(all: Prepared[], foreign = false): Prepared[] {
  const by = new Map<string, Prepared>()
  for (const p of all) {
    const key = JSON.stringify([p.server.transport === 'stdio' ? 'cmd' : 'url', p.server.url, p.server.command, p.server.args.map((a) => a.parts.map((x) => ('text' in x ? x.text : '\u0000')).join(''))])
    const have = by.get(key)
    if (!have || (have.server.unsupported && !p.server.unsupported) || (!p.server.unsupported && p.server.fields.length > have.server.fields.length)) by.set(key, p)
  }
  const rank = (p: Prepared) => (p.server.unsupported ? 3 : p.server.label === t('Local program') || p.server.warnings.includes(t(LOCAL_ADDRESS)) ? 2 : p.server.label === 'Docker' ? 1 : 0)
  const sorted = [...by.values()].sort((a, b) => rank(a) - rank(b))
  // Instructions often list many variants: only the usable ones, the most common first
  const usable = sorted.filter((p) => !p.server.unsupported)
  return foreign && usable.length ? usable.slice(0, 6) : sorted.slice(0, MAX_SERVERS)
}
