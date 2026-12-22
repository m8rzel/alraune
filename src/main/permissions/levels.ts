// Permission levels "Frei" and "Frei im Arbeitsordner" – purely functional, without DB (testable).
// "Nachfragen" is the previous check from rules.ts and stays unchanged.
//
// "Frei im Arbeitsordner": read everywhere, write and execute in the work folder without asking. Asked only for
// entries of the sensitive list (SENSITIVE_ITEMS): deleting/overwriting outside, sudo, git push/publishing,
// keys and credentials, system settings, commands on other machines. Plus, as before: rejected
// patterns, own "always ask" patterns, writing to execution-relevant files (.git/, hooks, .claude/settings.json …)
// and commands whose program is only determined at runtime ($CMD, eval "$X", xargs rm …).
// Wrappers (bash -c, sh -c, env, sudo, xargs, eval, $(…), `…`) are unwrapped as in rules.ts and checked recursively;
// content that can't be parsed (python -c, node -e, scripts …) is additionally searched roughly for sensitive words.
import { existsSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path'
import type { PermissionCheck, PermissionLevel, ProjectPermissions, SensitiveId } from '@shared/api/phase2'
import { connectorPolicy, splitMcpToolName } from '@shared/connector-policy'
import {
  analyzePart,
  autoAllowMatches,
  checkCommand,
  DEFAULT_ALWAYS_ASK,
  evaluatePermission,
  GIT_EXEC_KEY,
  gitRisk,
  isBlanketProgram,
  extractSubstitutions,
  joinWords,
  lexWords,
  matchesAnywhere,
  pathOf,
  protectedPathReason,
  rememberPatternFor,
  resolveProgram,
  splitCommand,
  stripHeredocs,
  toolCategory,
  WRITE_TOOLS,
  type PartInfo,
  type PermissionContext
} from './rules'
import { t as tr } from '@shared/i18n'

export const levelOf = (perms: ProjectPermissions): PermissionLevel => perms.level ?? 'ask'

/** Does the connector report the tool as read-only (last check)? Set by the main process (connectors.ts). */
let connectorToolReadOnly: (server: string, tool: string) => boolean = () => false
export function setConnectorReadOnlyLookup(fn: (server: string, tool: string) => boolean): void {
  connectorToolReadOnly = fn
}
export const sensitiveOn = (perms: ProjectPermissions, id: SensitiveId): boolean => perms.sensitive?.[id] !== false

const allow = (reason: string): PermissionCheck => ({ verdict: 'allow', reason, canRemember: false, remember: null })

/**
 * Entry point for all checks: chooses by the effective level (perms.level). Without a level = "Nachfragen" (previous
 * behavior, so plain rules calls and old tests stay unchanged).
 */
export function evaluateWithLevel(perms: ProjectPermissions, ctx: PermissionContext, toolName: string, input: Record<string, unknown>): PermissionCheck {
  const level = levelOf(perms)
  if (level === 'ask') return evaluatePermission(perms, ctx, toolName, input)
  const strict = evaluatePermission({ ...perms, autoAllow: [], alwaysAsk: [] }, ctx, toolName, input)
  // Explicitly rejected items (patterns, tools, connectors, network "reject") stay rejected at every level
  if (strict.verdict === 'deny') return strict
  const mcp = splitMcpToolName(toolName)
  if (mcp?.tool) {
    // Connector tools follow their own rule; "ask" is only free in "Frei"
    const { policy, source } = connectorPolicy(perms, mcp.server, mcp.tool)
    if (policy === 'allow' || level === 'free') return allow(tr('Connector tool is allowed'))
    // "Frei im Arbeitsordner": read-only without a card – also for connectors, as long as no own rule is set
    if (source === 'default' && connectorToolReadOnly(mcp.server, mcp.tool)) return allow(tr('Connector tool only reads'))
    return evaluatePermission(perms, ctx, toolName, input)
  }
  if (level === 'free') return allow(tr('Level “Unrestricted”: everything without asking'))
  const cat = toolCategory(toolName)
  if (cat === 'shell') {
    const raw = input.command
    const cmd = Array.isArray(raw) ? raw.map(String).join(' ') : String(raw ?? input.cmd ?? '')
    return checkCommandWorkspace(perms, ctx, cmd)
  }
  if (cat === 'file') return checkFileWorkspace(perms, ctx, toolName, input)
  if (cat === 'web') return allow(tr('Network is free in the level “Unrestricted in the working folder”'))
  return allow(tr('Tool runs without asking in the level “Unrestricted in the working folder”'))
}

// ---------- Paths ----------

const DEV_OK = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/

/** Temporary folders: writing there isn't "overwriting outside". */
export function tempDirs(): string[] {
  const t = resolve(tmpdir())
  return [...new Set(['/tmp', '/private/tmp', t, t.startsWith('/var/') ? '/private' + t : t])]
}

/** Folders where writing and deleting work without asking: project, worktree, allowed folders, /tmp. */
export function writableRoots(perms: ProjectPermissions, ctx: PermissionContext): string[] {
  return [...ctx.roots, ...perms.allowedDirs, ...tempDirs()].filter(Boolean).map((d) => resolve(d))
}

/** Is p inside one of the folders? strict = the folder itself doesn't count (rm -rf <project folder> is asked). */
function within(p: string, dirs: string[], strict: boolean): boolean {
  const inside = (q: string, ds: string[]) => ds.some((d) => (!strict && q === d) || q.startsWith(d.endsWith(sep) ? d : d + sep))
  if (!inside(p, dirs)) return false
  // Symlinks (also from earlier commands): the real location must be inside as well
  return inside(realExisting(p), dirs.map(realExisting))
}

/** Path with resolved symlinks for the existing beginning; the rest stays as it is. */
export function realExisting(p: string): string {
  let head = p
  const tail: string[] = []
  while (head !== dirname(head) && !existsSync(head)) {
    tail.unshift(basename(head))
    head = dirname(head)
  }
  try {
    return resolve(realpathSync(head), ...tail)
  } catch {
    return p
  }
}

/** Shell argument → absolute path; null = only known at runtime ($VAR, `…`, {a,b}, ~user, unknown cd). */
export function resolveArg(arg: string, cwd: string | null, home = homedir()): string | null {
  if (/[$`]/.test(arg) || /\{[^}]*,/.test(arg) || arg.includes('{}')) return null
  let a = arg
  // Glob (*, ?, […]): affected is what lies in the fixed starting folder – "~/*" is the home folder, "build/*" stays inside
  const g = a.search(/[*?[]/)
  if (g >= 0) {
    // "*/../.." or ".*" (also matches ".." in bash 3.2): the target can't be determined
    if (a.split('/').some((seg, i, all) => (seg === '..' && all.slice(0, i).join('/').search(/[*?[]/) >= 0) || /^\.[*?[]/.test(seg))) return null
    const head = a.slice(0, g)
    const dir = head.endsWith('/') ? head.slice(0, -1) || '/' : head.includes('/') ? head.slice(0, head.lastIndexOf('/')) || '/' : '.'
    const base = resolveArg(dir === '' ? '.' : dir, cwd, home)
    return base === null ? null : resolve(base, '*')
  }
  if (a === '~') a = home
  else if (a.startsWith('~/')) a = home + a.slice(1)
  else if (a.startsWith('~')) return null
  if (isAbsolute(a)) return resolve(a)
  return cwd === null ? null : resolve(cwd, a)
}

// Keys and credentials (relative to the home folder)
const CREDENTIAL_HOME = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.netrc',
  '.git-credentials',
  '.pypirc',
  '.npmrc',
  '.docker/config.json',
  '.kube',
  '.config/gh',
  '.config/gcloud',
  '.azure',
  '.password-store',
  '.vault-token',
  'Library/Keychains'
]
/** Rough indicators in the text (also $HOME/.ssh, paths in python -c …). */
const CREDENTIAL_MARKER = /(^|[\s/=~'"(:,])\.(ssh|aws|gnupg|netrc|git-credentials|pypirc|password-store|vault-token)(\/|$|[\s'")])|Library\/Keychains|\bid_(rsa|ed25519|ecdsa|dsa)\b|\.kube\/config|\.docker\/config\.json|\.config\/(gh|gcloud)\b/

/** Reason if a path contains keys or credentials (or is a .env file outside the work folders). */
export function credentialReason(abs: string, roots: string[], home = homedir()): string | null {
  if (abs.endsWith(sep + '*')) {
    // Glob: does the pattern hit a key folder? (the starting folder suffices as an approximation)
    const dir = abs.slice(0, -2) || sep
    for (const rel of CREDENTIAL_HOME) {
      const d = resolve(home, rel)
      if (d.startsWith(dir === sep ? sep : dir + sep)) return tr('Pattern under {dir} can match ~/{path} (keys or credentials)', { dir, path: rel })
    }
  }
  for (const rel of CREDENTIAL_HOME) {
    const d = resolve(home, rel)
    if (abs === d || abs.startsWith(d + sep)) return tr('~/{path} contains keys or credentials', { path: rel })
  }
  if (/^\.env(\..+)?$/.test(basename(abs)) && !within(abs, roots, false)) return tr('{file} outside the working folder can contain secrets', { file: basename(abs) })
  return null
}

// ---------- Sensitive detection per subcommand ----------

interface Hit {
  id: SensitiveId | 'protected' | 'unknown' | 'rule'
  reason: string
  remember: PermissionCheck['remember']
}

const DELETE_PROGS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash'])
const DEST_LAST_PROGS = new Set(['cp', 'gcp', 'ln', 'install', 'ditto', 'rsync'])
const ALL_TARGET_PROGS = new Set(['tee', 'touch', 'truncate', 'mkfifo'])
const MODE_FIRST_PROGS = new Set(['chmod', 'chown', 'chgrp', 'chflags', 'setfacl'])
/** All known write/delete programs (for xargs rm …: targets only come at runtime). */
const PATH_WRITERS = new Set([...DELETE_PROGS, ...DEST_LAST_PROGS, ...ALL_TARGET_PROGS, ...MODE_FIRST_PROGS, 'mv', 'dd', 'sed', 'gsed', 'xattr'])

const nonOptions = (args: string[]): string[] => {
  const out: string[] = []
  let ended = false
  for (const a of args) {
    if (!ended && a === '--') {
      ended = true
      continue
    }
    if (!ended && a.startsWith('-') && a !== '-') continue
    out.push(a)
  }
  return out
}

/** Value of an option (-o x, --output x, --output=x, -ox). */
function optionValues(args: string[], short: string[], long: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    for (const l of long) {
      if (a === l && args[i + 1] !== undefined) out.push(args[i + 1])
      else if (a.startsWith(l + '=')) out.push(a.slice(l.length + 1))
    }
    for (const s of short) {
      if (a === s && args[i + 1] !== undefined) out.push(args[i + 1])
      else if (a.startsWith(s) && a.length > s.length && !a.startsWith('--')) out.push(a.slice(s.length))
    }
  }
  return out
}

/** Paths a command writes or deletes. strict = deleting (the work folder itself counts as outside). */
function writeTargets(prog: string, args: string[]): { path: string; strict: boolean }[] {
  const ops = nonOptions(args)
  const t = (paths: string[], strict = false) => paths.map((path) => ({ path, strict }))
  if (DELETE_PROGS.has(prog)) return t(ops, true)
  if (prog === 'mv') {
    const dest = optionValues(args, ['-t'], ['--target-directory'])
    return [...t(dest.length ? ops : ops.slice(0, -1), true), ...t(dest.length ? dest : ops.slice(-1))]
  }
  if (DEST_LAST_PROGS.has(prog)) {
    const dest = optionValues(args, ['-t'], ['--target-directory'])
    if (dest.length) return t(dest)
    // rsync to another machine (host:path) checks "remote"
    const last = ops.at(-1)
    return last && !(prog === 'rsync' && isRemoteSpec(last)) && ops.length >= 2 ? t([last]) : []
  }
  if (ALL_TARGET_PROGS.has(prog)) return t(ops)
  if (MODE_FIRST_PROGS.has(prog)) return t(ops.slice(1))
  if (prog === 'dd') return t(args.filter((a) => a.startsWith('of=')).map((a) => a.slice(3)))
  if (prog === 'sed' || prog === 'gsed' || prog === 'perl' || prog === 'ruby') {
    // only with -i (in place); script arguments end up in it too, but point into the work folder (harmless)
    return args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place')) ? t(ops) : []
  }
  if (prog === 'xattr') return args.some((a) => /^-[a-zA-Z]*[wdc]/.test(a)) ? t(ops) : []
  if (prog === 'curl') return t([...optionValues(args, ['-o'], ['--output']), ...optionValues(args, [], ['--output-dir'])])
  if (prog === 'wget') return t([...optionValues(args, ['-O', '-P'], ['--output-document', '--directory-prefix'])])
  if (prog === 'unzip') return t(optionValues(args, ['-d'], []))
  if (prog === 'tar' || prog === 'gtar' || prog === 'bsdtar') {
    const mode = args[0] && !args[0].startsWith('-') ? args[0] : args.filter((a) => /^-[a-zA-Z]+$/.test(a)).join('')
    const out: string[] = []
    if (/[crux]/.test(mode)) out.push(...optionValues(args, ['-C'], ['--directory']))
    if (/[cru]/.test(mode)) {
      out.push(...optionValues(args, ['-f'], ['--file']))
      // tar cf archive.tar …: the archive is the first word after the mode
      if (args[0] && !args[0].startsWith('-') && args[0].includes('f') && args[1]) out.push(args[1])
    }
    return t(out)
  }
  return []
}

const isRemoteSpec = (a: string) => /^rsync:\/\//.test(a) || /^[^/\s]*[^/\s\\]:/.test(a)

const REMOTE_PROGS = new Set(['ssh', 'scp', 'sftp', 'mosh', 'telnet', 'rsh', 'rlogin'])

/** System settings: program → check whether the call only reads (then no prompt). */
const SYSTEM_PROGS: Record<string, (args: string[]) => boolean> = {
  defaults: (a) => ['read', 'read-type', 'domains', 'find', 'export', 'help'].includes(a.find((x) => !x.startsWith('-')) ?? 'help'),
  launchctl: (a) => ['list', 'print', 'print-disabled', 'blame', 'getenv', 'help', 'version', 'managerpid', 'manageruid', 'managername', 'error'].includes(a[0] ?? 'help'),
  systemsetup: (a) => a.every((x) => !x.startsWith('-set')),
  networksetup: (a) => a.every((x) => !/^-(set|add|remove|delete|create|ordernetworkservices|switchtolocation|import)/i.test(x)),
  scutil: (a) => !a.includes('--set'),
  pmset: (a) => a[0] === '-g',
  csrutil: (a) => a[0] === 'status',
  spctl: (a) => a.every((x) => /^(--status|-a|--assess|-v|--verbose|-t|--type|--context)$/.test(x) || !x.startsWith('-')) && !a.some((x) => /^--(master|global|add|remove|enable|disable)/.test(x)),
  tccutil: () => false,
  nvram: (a) => a.every((x) => x === '-p' || x === '-x' || (!x.startsWith('-') && !x.includes('='))),
  softwareupdate: (a) => a.every((x) => /^(-l|--list|--history|--list-full-installers)$/.test(x)),
  kextload: () => false,
  kextunload: () => false,
  kmutil: (a) => ['showloaded', 'inspect', 'print-diagnostics'].includes(a[0] ?? ''),
  profiles: (a) => ['list', 'show', 'status', '-L', '-P', '-C'].includes(a[0] ?? ''),
  sysadminctl: (a) => a.every((x) => !/^-(addUser|deleteUser|resetPasswordFor|adminUser|secureTokenOn|secureTokenOff|guestAccount|screenLock|autologin)/.test(x)),
  fdesetup: (a) => ['status', 'list', 'isactive', 'haspersonalrecoverykey', 'hasinstitutionalrecoverykey', 'supportsauthrestart', 'version', 'help'].includes(a[0] ?? 'help'),
  diskutil: (a) => ['list', 'info', 'information', 'activity', 'listfilesystems', 'apfs'].includes(a[0] ?? 'list') && !(a[0] === 'apfs' && !['list', 'listsnapshots', 'listcryptousers'].includes(a[1] ?? '')),
  dscl: (a) => a.some((x) => /^-(read|list|search|readall|readpl)$/.test(x)),
  crontab: (a) => a.length > 0 && a.every((x) => x === '-l' || x === '-u' || !x.startsWith('-')) && a.includes('-l'),
  at: () => false,
  atrm: () => false,
  systemctl: (a) => ['status', 'show', 'list-units', 'list-unit-files', 'is-active', 'is-enabled', 'cat'].includes(a.find((x) => !x.startsWith('-')) ?? 'status'),
  chsh: () => false,
  shutdown: () => false,
  reboot: () => false,
  halt: () => false,
  sysctl: (a) => !a.some((x) => x === '-w' || x.includes('=')),
  dseditgroup: (a) => a.includes('-o') && a[a.indexOf('-o') + 1] === 'read',
  pwpolicy: () => false,
  security: () => false // own entry "Anmeldedaten", see below
}

/** Publishing: program (+ subcommand). */
function publishReason(prog: string, args: string[], alt: string[] | null): string | null {
  const sub = (alt ?? [prog, ...args]).slice(1).find((x) => !x.startsWith('-')) ?? ''
  const words = nonOptions(args)
  if (prog === 'git' && sub === 'push') return tr('git push uploads changes')
  if (['npm', 'pnpm', 'bun', 'cargo', 'poetry', 'flit', 'vsce', 'ovsx', 'hatch', 'uv', 'dotnet', 'swift'].includes(prog) && (words[0] === 'publish' || (prog === 'dotnet' && words[0] === 'nuget' && words[1] === 'push')))
    return tr('{command} publishes a package', { command: `${prog} ${words[0]}` })
  if (prog === 'yarn' && (words[0] === 'publish' || (words[0] === 'npm' && words[1] === 'publish'))) return tr('{command} publishes a package', { command: 'yarn publish' })
  if (prog === 'gem' && words[0] === 'push') return tr('{command} publishes a package', { command: 'gem push' })
  if (prog === 'twine' && words[0] === 'upload') return tr('{command} publishes a package', { command: 'twine upload' })
  if ((prog === 'docker' || prog === 'podman') && (words[0] === 'push' || (words[0] === 'image' && words[1] === 'push') || (words[0] === 'buildx' && args.includes('--push'))))
    return tr('{program} push uploads an image', { program: prog })
  if (prog === 'gh') {
    const [a, b] = words
    if (a === 'release' && !['list', 'view', 'download'].includes(b ?? '')) return tr('{command}: publishes', { command: `gh release ${b ?? ''}`.trim() })
    if (a === 'pr' && ['create', 'merge', 'close', 'ready', 'comment', 'review', 'edit'].includes(b ?? '')) return tr('gh pr {sub}: changes a pull request', { sub: b })
    if (a === 'repo' && ['create', 'delete', 'edit', 'rename', 'archive', 'fork', 'sync'].includes(b ?? '')) return tr('gh repo {sub}: changes a repository', { sub: b })
    if (a === 'issue' && ['create', 'close', 'comment', 'edit', 'delete', 'reopen', 'transfer'].includes(b ?? '')) return tr('{command}: publishes', { command: `gh issue ${b}` })
    if (a === 'gist' && ['create', 'edit', 'delete'].includes(b ?? '')) return tr('{command}: publishes', { command: `gh gist ${b}` })
    if (a === 'api' && args.some((x) => /^(-X|--method)$/.test(x) || /^-(f|F)$/.test(x) || /^--(field|raw-field|input)/.test(x))) return tr('gh api with write access')
  }
  return null
}

// Rough word search in uncheckable content (python -c, node -e, script arguments …)
const OPAQUE_MARKERS: { id: SensitiveId; re: RegExp; reason: string }[] = [
  { id: 'sudo', re: /(^|[^\w-])(sudo|doas|pkexec)([^\w-]|$)/, reason: 'Command that cannot be checked contains sudo' },
  { id: 'publish', re: /\bgit\b[^|;&]{0,40}\bpush\b|\b(npm|pnpm|yarn|cargo|poetry|vsce)\s+publish\b|\btwine\s+upload\b|\bdocker\s+push\b/, reason: 'Command that cannot be checked contains git push/publish' },
  {
    id: 'system',
    re: /\bdefaults\s+(write|delete|import|rename)\b|\blaunchctl\s+(load|unload|bootstrap|bootout|enable|disable|submit|kickstart|kill|setenv|config)\b|\b(systemsetup|networksetup|tccutil|csrutil|kextload|nvram)\b|\bcrontab\s+(-[re]\b|[^-\s])/,
    reason: 'Command that cannot be checked contains system settings'
  },
  { id: 'credentials', re: CREDENTIAL_MARKER, reason: 'Command that cannot be checked accesses keys or credentials' },
  { id: 'outsideWrite', re: /(^|[^\w-])(rm|rmdir|shred|unlink|srm|trash|dd|truncate)\s|\bfind\b[^|;&]*\s-delete\b|>\s*[~/]/, reason: 'Command that cannot be checked may delete or overwrite outside the working folder' },
  { id: 'remote', re: /(^|[^\w-])(ssh|scp|sftp|mosh|telnet)\s|\brsync\b[^|;&]*\s[\w.@-]+:/, reason: 'Command that cannot be checked accesses another machine' },
  { id: 'credentials', re: /\bsecurity\s+(find|dump|export|unlock|add|delete|set)-/, reason: 'Command that cannot be checked accesses the keychain' }
]

interface State {
  /** Work folder for relative paths; null = unknown (cd with variable, popd …). */
  cwd: string | null
  /** Did an uncheckable part occur anywhere (also nested) (python -c, script, heredoc to an interpreter …)? */
  opaque: { seen: boolean; okRedirects?: string[] }
}

/** "Allow folder" only for deep folders – never /, /Users, the home folder itself. */
function rememberDir(abs: string, home: string): PermissionCheck['remember'] {
  const d = dirname(abs)
  const depth = d.split(sep).filter(Boolean).length
  if (d === home || resolve(home, '..') === d || depth < 3) return null
  return { kind: 'dir', value: d }
}

function partHits(perms: ProjectPermissions, roots: string[], a: PartInfo, part: string, st: State, home: string, canon: string): Hit[] {
  const hits: Hit[] = []
  const tokens = a.tokens
  if (!tokens.length) return hits
  const prog = resolveProgram(tokens[0]).name
  const args = tokens.slice(1)
  if (prog === 'git') {
    const r = gitConfigRisk(args)
    if (r) hits.push({ id: 'protected', reason: r, remember: null })
    // All git options that start programs (also after the subcommand: --upload-pack, clone -c/--config, -u …) –
    // the same check as in "Nachfragen". Excepted is what stays in the work folder (branches, diff output; config see above).
    // Split off global options first (checked by the loop below or the write target check for -C/--work-tree),
    // otherwise gitRisk would already stop there and not see --upload-pack & co. after the subcommand
    let gi = 0
    while (gi < args.length && args[gi].startsWith('-')) gi += /^(-c|-C|--config-env|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix|--attr-source)$/.test(args[gi]) ? 2 : 1
    if (args.slice(0, gi).some((o) => /^--(exec-path|super-prefix|attr-source)/.test(o))) hits.push({ id: 'protected', reason: tr('git --exec-path/--super-prefix/--attr-source: redirects what git runs'), remember: null })
    const gr = gitRisk(args.slice(gi).map((t) => ({ text: t, dyn: /[$`]/.test(t) })))
    if (gr && !/^git (branch|config)\b|--output|Variablen oder Platzhalter|variables or placeholders/.test(gr)) hits.push({ id: 'protected', reason: gr, remember: null })
    // git -c key=val / --config-env key=ENV before the subcommand: the same execution-relevant keys
    for (let i = 0; i < args.length && args[i].startsWith('-'); i++) {
      const o = args[i]
      const val = o === '-c' || o === '--config-env' ? args[++i] : o.startsWith('--config-env=') ? o.slice(13) : o.startsWith('-c') && o.length > 2 ? o.slice(2) : null
      if (val && GIT_EXEC_KEY.test(val.split('=')[0] + '=')) {
        hits.push({ id: 'protected', reason: tr('{option}: determines what git runs', { option: `git ${o.startsWith('--config-env') ? '--config-env' : '-c'} ${val.split('=')[0]}` }), remember: null })
        break
      }
      if (/^(-C|--git-dir|--work-tree|--namespace|--exec-path)$/.test(o)) i++
    }
  }
  const on = (id: SensitiveId) => sensitiveOn(perms, id)
  // remembered approvals ("always allow") take precedence for git push/publishing/remote access
  const remembered = perms.autoAllow.some((p) => autoAllowMatches(p, canon, false))

  if (a.elevated && on('sudo')) hits.push({ id: 'sudo', reason: tr('{program}: command with elevated privileges', { program: a.elevated }), remember: null })

  // Credentials: every argument as a path (also option values --file=…) and rough indicators in the text
  if (on('credentials')) {
    if (prog === 'security') hits.push({ id: 'credentials', reason: tr('security: access to the keychain'), remember: null })
    for (const raw of args) {
      const val = raw.startsWith('-') && raw.includes('=') ? raw.slice(raw.indexOf('=') + 1) : raw
      if (val.startsWith('-')) continue
      const abs = resolveArg(val, st.cwd, home)
      const r =
        (abs ? credentialReason(abs, roots, home) : null) ??
        (CREDENTIAL_MARKER.test(val) ? tr('Path to keys or credentials') : null) ??
        // Glob whose target can't be determined (…/../.s?h …): may hit keys
        (!abs && /[*?[]/.test(val) && /(^|\/)\.\.?([*?[/]|$)|(^|\/)\.[^/]*[*?[]/.test(val) ? tr('Pattern {pattern} can match keys outside', { pattern: val }) : null)
      if (r) {
        hits.push({ id: 'credentials', reason: r, remember: null })
        break
      }
    }
  }

  const sysCheck = SYSTEM_PROGS[prog]
  if (sysCheck && prog !== 'security' && !sysCheck(args) && on('system')) hits.push({ id: 'system', reason: tr('{program}: changes system settings', { program: prog }), remember: null })

  const pub = publishReason(prog, args, a.alt)
  if (pub && on('publish') && !remembered) {
    const pat = rememberPatternFor(part)
    hits.push({ id: 'publish', reason: pub, remember: pat ? { kind: 'command', value: pat } : null })
  }

  const remoteRsync = (prog === 'rsync' || prog === 'scp') && nonOptions(args).some(isRemoteSpec)
  if ((REMOTE_PROGS.has(prog) || remoteRsync) && on('remote') && !remembered) {
    const pat = rememberPatternFor(part)
    hits.push({ id: 'remote', reason: tr('{program}: access to another machine', { program: prog }), remember: pat ? { kind: 'command', value: pat } : null })
  }

  // Symlink to a folder outside: afterwards one could delete or read there via a path "in the work folder"
  if (prog === 'ln' && on('outsideWrite')) {
    const ops = nonOptions(args)
    for (const src of ops.slice(0, Math.max(1, ops.length - 1))) {
      const abs = resolveArg(src, st.cwd, home)
      if (abs && within(abs, roots, false)) continue
      hits.push({ id: 'outsideWrite', reason: abs ? tr('ln points to a path outside the working folder: {path}', { path: abs }) : tr('ln points to a path that is only known at runtime: {path}', { path: src }), remember: null })
      break
    }
  }

  // Deleting/overwriting outside the work folders
  if (on('outsideWrite')) {
    if (a.repeater && PATH_WRITERS.has(prog)) {
      hits.push({ id: 'outsideWrite', reason: tr('{program}: targets are only known at run time', { program: `${a.repeater} ${prog}` }), remember: null })
    } else {
      const targets = writeTargets(prog, args)
      // find -delete or -exec rm …: everything under the starting folders is affected
      if (prog === 'find' && (args.includes('-delete') || (args.some((x) => ['-exec', '-execdir', '-ok', '-okdir'].includes(x)) && a.nested.some(execWrites)))) {
        const starts: string[] = []
        for (const x of args) {
          if (x.startsWith('-') || x === '(' || x === '!') break
          starts.push(x)
        }
        targets.push(...(starts.length ? starts : ['.']).map((path) => ({ path, strict: false }))) // find doesn't delete the starting folder "." itself
      }
      if (prog === 'fd' || prog === 'fdfind') {
        const i = args.findIndex((x) => /^(-x|-X|--exec|--exec-batch)$/.test(x))
        if (i >= 0 && execWrites(args.slice(i + 1).join(' '))) hits.push({ id: 'outsideWrite', reason: tr('{program}: targets are only known at run time', { program: `${prog} --exec` }), remember: null })
      }
      if (prog === 'git') {
        // git -C/--work-tree/--git-dir on a foreign folder with a writing subcommand
        const lead: string[] = []
        for (let i = 0; i < args.length && args[i].startsWith('-'); i++) {
          lead.push(args[i])
          if (/^(-C|-c|--git-dir|--work-tree|--namespace|--config-env|--exec-path|--super-prefix|--attr-source)$/.test(args[i]) && args[i + 1] !== undefined) lead.push(args[++i])
        }
        const dirs = optionValues(lead, ['-C'], ['--git-dir', '--work-tree'])
        const sub = (a.alt ?? tokens).slice(1).find((x) => !x.startsWith('-')) ?? ''
        const reading = ['status', 'log', 'diff', 'show', 'branch', 'rev-parse', 'ls-files', 'describe', 'blame', 'grep', 'shortlog', 'remote', 'tag', 'cat-file', 'reflog', 'fetch', 'ls-remote'].includes(sub)
        if (!reading) targets.push(...dirs.map((path) => ({ path, strict: false })))
      }
      for (const tg of targets) {
        if (DEV_OK.test(tg.path)) continue
        const abs = resolveArg(tg.path, st.cwd, home)
        if (abs && within(abs, roots, tg.strict)) continue
        const deletes = DELETE_PROGS.has(prog) || tg.strict
        hits.push({
          id: 'outsideWrite',
          reason: abs
            ? deletes
              ? tr('{program} deletes outside the working folder: {path}', { program: prog, path: abs })
              : tr('{program} writes outside the working folder: {path}', { program: prog, path: abs })
            : deletes
              ? tr('{program} deletes in a path that is only known at runtime: {path}', { program: prog, path: tg.path })
              : tr('{program} writes to a path that is only known at runtime: {path}', { program: prog, path: tg.path }),
          remember: abs ? rememberDir(abs, home) : null
        })
        break
      }
    }
  }

  return hits
}

/**
 * git config that determines what git executes (core.fsmonitor, hooksPath, sshCommand, aliases, filters …) or writes outside
 * the project (--global/--system/--file). Reading (--get, --list …) stays free.
 */
export function gitConfigRisk(args: string[]): string | null {
  let i = 0
  while (i < args.length && args[i].startsWith('-')) i += /^(-C|-c|--git-dir|--work-tree|--namespace|--config-env|--exec-path)$/.test(args[i]) ? 2 : 1
  if (args[i] !== 'config') return null
  const rest = args.slice(i + 1)
  if (rest.some((x) => /^(--get|--get-all|--get-regexp|--get-urlmatch|-l|--list|--show-origin|--show-scope|--name-only|--null|-z|get|list)$/.test(x)) && !rest.some((x) => /^(set|unset|--unset|--unset-all|--add|--replace-all|--rename-section|--remove-section|-e|--edit)$/.test(x)))
    return null
  const keys = rest.filter((x) => !x.startsWith('-'))
  if (keys.length < 2 && !rest.some((x) => /^(--unset|--unset-all|--remove-section|--rename-section|-e|--edit)$/.test(x))) return null // only one key = reading
  if (rest.some((x) => /^(--global|--system|--file|-f|--blob)$/.test(x) || x.startsWith('--file='))) return tr('git config writes outside the project (--global/--system/--file)')
  const key = (keys[0] === 'set' || keys[0] === 'unset' ? keys[1] : keys[0]) ?? ''
  if (GIT_EXEC_KEY.test(key) || /^(filter\.|gpg\.)/i.test(key))
    return tr('{option}: determines what git runs', { option: `git config ${key}` })
  return null
}

/** Does an -exec/--exec command start a write/delete program or something uncheckable (shell, interpreter …)? */
function execWrites(cmd: string): boolean {
  const first = lexWords(cmd)[0]?.text ?? ''
  const name = resolveProgram(first).name
  return !first || PATH_WRITERS.has(name) || isBlanketProgram(name)
}

/** Own "always ask" patterns; in the free levels the sensitive list replaces the old defaults (rm -rf, git push …). */
const userAlwaysAsk = (perms: ProjectPermissions) => perms.alwaysAsk.filter((p) => !DEFAULT_ALWAYS_ASK.includes(p))

const CD = new Set(['cd', 'pushd', 'popd', 'chdir'])

function nextCwd(tokens: string[], st: State, home: string): string | null {
  const prog = tokens[0]
  if (prog === 'popd') return null
  const target = tokens.slice(1).find((x) => !/^-[LPe@]+$/.test(x))
  if (target === undefined) return prog === 'pushd' ? null : home
  if (target === '-') return null
  return resolveArg(target, st.cwd, home)
}

/** Checks a shell command in the level "Frei im Arbeitsordner". */
export function checkCommandWorkspace(perms: ProjectPermissions, ctx: PermissionContext, command: string, home = homedir()): PermissionCheck {
  // Rejected items first (patterns, network "reject", rough raw text check) – exactly as in "Nachfragen"
  const strict = checkCommand({ ...perms, autoAllow: [], alwaysAsk: [] }, command)
  if (strict.verdict === 'deny') return strict
  const roots = writableRoots(perms, ctx)
  const hits: Hit[] = []
  const opaque: State['opaque'] = { seen: false, okRedirects: [] }
  // Heredoc text (python3 - <<'EOF' …) is input, not commands; the rough sensitive search below still sees it
  const original = command
  const hd = stripHeredocs(command)
  // Heredoc the scanner can't read unambiguously: ask instead of guessing (fail-closed)
  if (hd.unsure) return { verdict: 'ask', reason: tr('Heredoc cannot be read unambiguously'), canRemember: false, remember: null }
  command = hd.command
  // Variables through which programs start commands (GIT_SSH_COMMAND='rm -rf ~' git fetch …): content can't be parsed
  // (also via export/declare/typeset; GIT_* covers GIT_CONFIG_COUNT/KEY_n/VALUE_n, GIT_PROXY_COMMAND …)
  if (/(^|[\s;&|('"\\])(GIT_\w+|SSH_ASKPASS|\w*PAGER|LESSOPEN|LESSCLOSE|EDITOR|VISUAL|BROWSER|LD_\w+|DYLD_\w+|BASH_ENV|ENV|PROMPT_COMMAND|PERL5\w*|NODE_OPTIONS|PYTHON\w*|RUBYOPT|ZDOTDIR)=/.test(command)) opaque.seen = true
  walk(perms, roots, command, { cwd: resolve(ctx.cwd), opaque }, home, hits, 0)
  // Unparseable content (also heredocs to python/node …): roughly search the whole command text for sensitive words
  if (opaque.seen) {
    const remembered = perms.autoAllow.some((p) => autoAllowMatches(p, joinWords(lexWords(original).map((w) => w.text)), false))
    for (const m of OPAQUE_MARKERS) {
      // Redirects already checked precisely above and found fine (cat > /tmp/x.mjs <<'EOF') don't count again roughly
      const text = m.id === 'outsideWrite' ? withoutCheckedRedirects(original, opaque.okRedirects ?? []) : original
      if (!sensitiveOn(perms, m.id) || hits.some((h) => h.id === m.id) || !m.re.test(text)) continue
      if (m.id === 'publish' && remembered) continue
      hits.push({ id: m.id, reason: tr(m.reason), remember: null })
    }
  }
  if (!hits.length) return allow(tr('Level “Unrestricted in the working folder”: nothing sensitive in the command'))
  const first = hits.find((h) => h.id !== 'outsideWrite' && h.id !== 'publish' && h.id !== 'remote') ?? hits[0]
  const kinds = new Set(hits.map((h) => `${h.id}:${h.remember?.value ?? ''}`))
  const remember = kinds.size === 1 && first.remember ? first.remember : null
  const sensitive = first.id === 'protected' || first.id === 'unknown' || first.id === 'rule' ? undefined : first.id
  return { verdict: 'ask', reason: first.reason, canRemember: !!remember, remember, ...(sensitive ? { sensitive } : {}) }
}

function walk(perms: ProjectPermissions, roots: string[], command: string, st: State, home: string, hits: Hit[], depth: number): void {
  if (depth > 4) {
    hits.push({ id: 'unknown', reason: tr('Command nested too deeply'), remember: null })
    return
  }
  const { parts } = splitCommand(command)
  // Command substitutions $(…) and `…` as separate commands
  for (const sub of extractSubstitutions(command)) walk(perms, roots, sub, { ...st }, home, hits, depth + 1)
  const ask = userAlwaysAsk(perms)
  for (const part of parts) {
    redirectHits(perms, roots, part, st, home, hits)
    partWalk(perms, roots, part, st, home, hits, depth, ask)
  }
}

/** Removes the precisely checked output redirects (> target, >> target, 2> target) from the text – once per target. */
function withoutCheckedRedirects(text: string, targets: string[]): string {
  for (const t of targets) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    text = text.replace(new RegExp(`(?:\\d|&)?>>?\\|?\\s*(['"]?)${esc}\\1(?=$|[\\s;&|)])`), ' ')
  }
  return text
}

/** Redirects of a subcommand (relative to the work folder at this point, a preceding cd counts). */
function redirectHits(perms: ProjectPermissions, roots: string[], part: string, st: State, home: string, hits: Hit[]): void {
  // Output redirects: execution-relevant files and targets outside
  for (const target of splitCommand(part).redirects) {
    if (DEV_OK.test(target)) {
      st.opaque.okRedirects?.push(target)
      continue
    }
    const r = protectedPathReason(target)
    if (r) {
      hits.push({ id: 'protected', reason: tr('Redirect into an execution-relevant file: {file}', { file: r }), remember: null })
      continue
    }
    const abs = resolveArg(target, st.cwd, home)
    const pr = abs ? protectedPathReason(abs) : null
    if (pr) {
      hits.push({ id: 'protected', reason: tr('Redirect into an execution-relevant file: {file}', { file: pr }), remember: null })
      continue
    }
    if (sensitiveOn(perms, 'credentials') && abs && credentialReason(abs, roots, home))
      hits.push({ id: 'credentials', reason: tr('Redirect: {reason}', { reason: credentialReason(abs, roots, home) }), remember: null })
    else if (sensitiveOn(perms, 'outsideWrite') && !(abs && within(abs, roots, false)))
      hits.push({
        id: 'outsideWrite',
        reason: abs ? tr('Redirect writes outside the working folder: {path}', { path: abs }) : tr('Redirect into a path that is only known at runtime: {path}', { path: target }),
        remember: abs ? rememberDir(abs, home) : null
      })
    else st.opaque.okRedirects?.push(target)
  }
  // Input redirects (< file) on credentials
  if (sensitiveOn(perms, 'credentials')) {
    for (const m of part.matchAll(/(?<![<0-9])<(?![<(&])\s*([^\s<>|&;()]+)/g)) {
      const src = lexWords(m[1])[0]?.text ?? ''
      const abs = resolveArg(src, st.cwd, home)
      const r = abs ? credentialReason(abs, roots, home) : CREDENTIAL_MARKER.test(src) ? tr('Path to keys or credentials') : null
      if (r) hits.push({ id: 'credentials', reason: tr('Input redirect: {reason}', { reason: r }), remember: null })
    }
  }
}

const STDIN_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish', 'csh', 'tcsh', 'busybox', 'ash', 'yash', 'pwsh', 'nu', 'osascript'])

function partWalk(perms: ProjectPermissions, roots: string[], part: string, st: State, home: string, hits: Hit[], depth: number, ask: string[]): void {
  const a = analyzePart(part)
  if (a.opaque || a.repeater) st.opaque.seen = true
  const canon = joinWords(a.tokens)
  const alt = a.alt ? joinWords(a.alt) : null
  const lc = (x: string) => x.toLowerCase()
  const al = ask.find((p) => matchesAnywhere(lc(p), lc(part)) || matchesAnywhere(lc(p), lc(canon)) || (alt !== null && matchesAnywhere(lc(p), lc(alt))))
  if (al) hits.push({ id: 'rule', reason: tr('‚{pattern}‘ is always asked', { pattern: al }), remember: null })
  const prog = a.tokens[0] ? resolveProgram(a.tokens[0]).name : ''
  if (CD.has(prog) && !a.elevated) {
    const next = nextCwd(a.tokens, st, home)
    if (next && sensitiveOn(perms, 'credentials') && credentialReason(next, roots, home)) hits.push({ id: 'credentials', reason: credentialReason(next, roots, home)!, remember: null })
    st.cwd = next
    return
  }
  // bash -c '…', eval '…', find -exec …, watch …: content recursively (own state, cd inside has no effect outside)
  for (const n of a.nested) walk(perms, roots, n, { ...st }, home, hits, depth + 1)
  if (a.protectedWrite) hits.push({ id: 'protected', reason: a.hard ?? tr('Writes to an execution-relevant file'), remember: null })
  if (a.dynProgram) hits.push({ id: 'unknown', reason: a.hard ?? tr('Command is only known at runtime'), remember: null })
  // A shell without -c and without a script file reads commands from input (echo … | bash, curl … | sh): not checkable.
  // Exception: heredoc to the shell – the caller checks its lines individually.
  if (STDIN_SHELLS.has(prog) && !a.nested.length && !part.includes('<<') && a.tokens.slice(1).every((t) => t.startsWith('-')))
    hits.push({ id: 'unknown', reason: tr('{program} reads commands from input – cannot be checked', { program: prog }), remember: null })
  if (a.repeater && a.tokens[0] && (['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'busybox', 'eval'].includes(prog) || isBlanketProgram(prog)))
    hits.push({ id: 'unknown', reason: tr('{program} starts a shell with arguments that are only known at runtime', { program: a.repeater }), remember: null })
  hits.push(...partHits(perms, roots, a, part, st, home, canon))
}

/** File tools (Read, Write, Edit, Glob, Grep …) in the level "Frei im Arbeitsordner". */
export function checkFileWorkspace(perms: ProjectPermissions, ctx: PermissionContext, toolName: string, input: Record<string, unknown>, home = homedir()): PermissionCheck {
  const p = pathOf(input)
  if (!p) return allow(tr('No path: in the working folder'))
  const abs = resolveArg(p, resolve(ctx.cwd), home) ?? resolve(ctx.cwd, p)
  const roots = writableRoots(perms, ctx)
  const cred = credentialReason(abs, roots, home)
  if (cred && sensitiveOn(perms, 'credentials')) return { verdict: 'ask', reason: cred, canRemember: false, remember: null, sensitive: 'credentials' }
  if (!WRITE_TOOLS.has(toolName.toLowerCase())) return allow(tr('Reading is free everywhere'))
  const r = protectedPathReason(abs)
  if (r) return { verdict: 'ask', reason: tr('Execution-relevant file: {file}', { file: r }), canRemember: false, remember: null }
  if (within(abs, roots, false)) return allow(tr('Writing in the working folder'))
  if (!sensitiveOn(perms, 'outsideWrite')) return allow(tr('Writing outside is turned off in the sensitive list'))
  const remember = rememberDir(abs, home)
  return { verdict: 'ask', reason: tr('Writes outside the working folder: {path}', { path: abs }), canRemember: !!remember, remember, sensitive: 'outsideWrite' }
}
