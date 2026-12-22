// Map project permissions to the options of the individual CLIs – purely functional (testable).
// Claude Code and OpenCode ask Leitstand per call (full enforcement: shell and write access
// all go through the permission prompt, the CLIs get no blanket approval for commands).
// Codex and Gemini CLI can't ask in background mode → only sandbox/lists, honestly labeled.
import type { HarnessEnforcement, ProjectPermissions } from '@shared/api/phase2'
import type { HarnessId } from '@shared/types'
import { serverPolicy, splitMcpToolName, type ServerPolicy } from '@shared/connector-policy'
import { levelOf } from './levels'
import { isBlanketProgram, isNetworkCommand, isSimpleCommand, lexWords, normCmd, resolveProgram } from './rules'
import { PRODUCT_NAME } from '@shared/brand'
import { t as tr } from '@shared/i18n'

/** Level "Frei" without any block (no rejected patterns/tools, network not "reject")? Then the CLI may do everything itself. */
export function isUnrestrictedFree(perms: ProjectPermissions): boolean {
  return levelOf(perms) === 'free' && perms.deny.length === 0 && (perms.denyTools ?? []).length === 0 && perms.network !== 'deny'
}

/** Network for CLIs without prompting: in "Nachfragen" only with "allow", in the free levels except with "reject". */
const networkOn = (perms: ProjectPermissions) => (levelOf(perms) === 'ask' ? perms.network === 'allow' : perms.network !== 'deny')

/**
 * Only read-only commands without options that start programs or write files – for CLIs that can't ask
 * (Gemini, Grok) in the level "Frei im Arbeitsordner". Deliberately without cat/head/tail/grep: the CLIs only compare
 * the beginning and could read keys (~/.ssh …) with them.
 */
// echo is deliberately missing: a prefix comparison would let "echo … >> ~/.zshrc" through
export const CLI_READONLY_PREFIXES = ['ls', 'pwd', 'which', 'file', 'stat', 'wc', 'git status', 'git rev-parse', 'git ls-files']

/** Keys and credentials as path patterns (Grok --deny Read(…)). */
const CREDENTIAL_GLOBS = ['~/.ssh/**', '~/.aws/**', '~/.gnupg/**', '~/.netrc', '~/.git-credentials', '~/.pypirc', '~/.npmrc', '~/.docker/config.json', '~/.kube/**', '~/.config/gh/**', '~/.config/gcloud/**', '~/Library/Keychains/**']

/** Sensitive commands as prefix blocks for CLIs without prompting (Grok); wrappers (bash -c …) don't catch this – honestly labeled. */
const SENSITIVE_PREFIXES: Record<string, string[]> = {
  sudo: ['sudo', 'doas', 'su', 'pkexec'],
  publish: ['git push', 'npm publish', 'pnpm publish', 'yarn publish', 'cargo publish', 'docker push', 'gh release', 'gh pr merge'],
  credentials: ['security'],
  system: ['defaults write', 'defaults delete', 'launchctl', 'systemsetup', 'networksetup', 'pmset', 'csrutil', 'nvram', 'tccutil', 'crontab'],
  remote: ['ssh', 'scp', 'sftp']
}

const SAFE = /^[^,()]+$/

/** A "without asking" pattern must not go out as a CLI approval if it also covers an "always ask"/"rejected" pattern. */
export function coversStricter(pattern: string, perms: ProjectPermissions): boolean {
  const p = normCmd(pattern).replace(/\s*\*$/, '')
  return [...perms.alwaysAsk, ...perms.deny].some((x) => {
    const s = normCmd(x)
    return s === p || s.startsWith(p + ' ') || p === ''
  })
}

/** Pattern without wildcards or with "*" only at the end → prefix; otherwise null (left to the prompt). */
function prefixOf(pattern: string): string | null {
  const p = normCmd(pattern)
  if (!SAFE.test(p)) return null
  if (!p.includes('*')) return p
  const m = /^(.*?)\s*\*$/.exec(p)
  return m && !m[1].includes('*') && m[1] ? m[1] : null
}

// Programs whose options start commands or write files (git diff --output, find -exec, rg --pre …).
// The CLIs only compare the beginning of the command → never such patterns as CLI approval, but via the prompt.
const OPTION_RISKY_PROGRAMS = new Set(['find', 'rg', 'fd', 'tar', 'gtar', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'docker', 'podman', 'kubectl', 'oc', 'sed', 'gsed', 'awk', 'xargs', 'make', 'gmake'])
// git subcommands without options that start programs, write files or delete branches
const GIT_CLI_SAFE = new Set(['status', 'rev-parse', 'ls-files', 'describe', 'merge-base', 'blame', 'cat-file'])

/** May a prefix go to a CLI as a blanket approval (no dangerous options possible)? */
export function isCliSafePrefix(pre: string): boolean {
  const words = lexWords(pre)
  if (!words.length || words.some((w) => w.dyn)) return false
  const first = words[0].text
  // The CLI compares paths (/usr/bin/x, ./x) and \x literally → don't approve
  if (first.includes('/') || first.startsWith('\\')) return false
  const name = resolveProgram(first).name.toLowerCase()
  if (isBlanketProgram(name) || OPTION_RISKY_PROGRAMS.has(name)) return false
  if (name === 'git') return words.length >= 2 && GIT_CLI_SAFE.has(words[1].text)
  return true
}

/** Shell patterns a CLI may approve without asking. */
export function cliAutoAllowPrefixes(perms: ProjectPermissions): string[] {
  const out: string[] = []
  for (const pat of perms.autoAllow) {
    const pre = prefixOf(pat)
    if (!pre || coversStricter(pre, perms) || !isCliSafePrefix(pre) || !isSimpleCommand(pre) || /[A-Z]/.test(pre)) continue
    if (perms.network === 'deny' && isNetworkCommand(pre)) continue
    out.push(pre)
  }
  return [...new Set(out)]
}

export interface ClaudePermissionArgs {
  allowedTools: string[]
  disallowedTools: string[]
  addDirs: string[]
  /** Permission mode for Claude Code (missing = "default" with prompting via Leitstand). */
  permissionMode?: 'bypassPermissions' | 'default'
  /**
   * Don't allow Read/Glob/Grep up front: reading outside the work folder then goes via permission_request so that
   * Leitstand can ask about keys and credentials (~/.ssh …) ("Frei im Arbeitsordner"). Inside the work folder
   * Claude Code reads without asking anyway.
   */
  readsViaLeitstand?: boolean
}

/**
 * Claude Code: --allowedTools Bash(pattern:*) (only safe prefixes; with the Leitstand MCP buildClaudeArgs omits them,
 * then every command goes via permission_request), --disallowedTools for rejected ones, --add-dir for allowed folders.
 */
export function claudePermissionArgs(perms: ProjectPermissions, bypassAllowed = true): ClaudePermissionArgs {
  // Exact (without ":*"): Claude then allows no extra arguments. With the Leitstand MCP buildClaudeArgs omits Bash(…) entirely.
  const allowedTools = cliAutoAllowPrefixes(perms).map((p) => `Bash(${p})`)
  for (const t of perms.allowTools) {
    if (!SAFE.test(t)) continue
    if (perms.network === 'deny' && /^web/i.test(t)) continue
    allowedTools.push(t)
  }
  if (perms.network === 'allow' || (levelOf(perms) !== 'ask' && perms.network !== 'deny')) allowedTools.push('WebFetch', 'WebSearch')
  const disallowedTools = perms.deny
    .map((p) => prefixOf(p))
    .filter((p): p is string => !!p)
    .map((p) => `Bash(${p}:*)`)
  if (perms.network === 'deny') disallowedTools.push('WebFetch', 'WebSearch')
  // Connector permissions: "reject" as --disallowedTools. Only block a whole connector if none of its tools
  // is individually allowed (Claude: block takes precedence over approval) – otherwise the prompt (permission_request) rejects the rest.
  for (const t of perms.denyTools ?? []) {
    if (!SAFE.test(t)) continue
    const m = splitMcpToolName(t)
    if (m && !m.tool && perms.allowTools.some((a) => a.startsWith(`mcp__${m.server}__`))) continue
    disallowedTools.push(t)
  }
  const level = levelOf(perms)
  return {
    allowedTools: [...new Set(allowedTools)],
    disallowedTools: [...new Set(disallowedTools)],
    addDirs: [...new Set(perms.allowedDirs)],
    ...(level === 'free' && bypassAllowed && isUnrestrictedFree(perms) ? { permissionMode: 'bypassPermissions' as const } : {}),
    ...(level === 'workspace' && perms.sensitive?.credentials !== false ? { readsViaLeitstand: true } : {})
  }
}

const tomlStr = (s: string) => JSON.stringify(s)

// ---------- Connector tools (the user's MCP servers) per CLI ----------

/** Tool names that have a rule. */
const toolsWith = (sp: ServerPolicy, p: string) => Object.entries(sp.tools).filter(([, v]) => v === p).map(([k]) => k)

/** Connector rule for the mapping; without project permissions (tests without context): "ask". */
export function connectorServerPolicy(perms: ProjectPermissions | null | undefined, server: string): ServerPolicy {
  return serverPolicy(perms ?? null, server)
}

/**
 * Codex (approval_policy=never, can't ask): checked with codex 0.178.0.
 * Default "auto" only lets tools with readOnlyHint through and blocks the rest ("requires approval, but approval
 * policy is never"); "approve" lets all through. Mapping: allow → approve, ask → auto (reading yes, writing
 * blocked), reject → don't include the connector or disabled_tools. null = omit the connector.
 */
export function codexConnectorConfig(sp: ServerPolicy): { enabledTools?: string[]; disabledTools: string[]; defaultApproval: 'approve' | 'auto'; toolApprove: string[] } | null {
  const allowed = toolsWith(sp, 'allow')
  const denied = toolsWith(sp, 'deny')
  if (sp.server === 'deny') return allowed.length ? { enabledTools: allowed, disabledTools: [], defaultApproval: 'approve', toolApprove: [] } : null
  return { disabledTools: denied, defaultApproval: sp.server === 'allow' ? 'approve' : 'auto', toolApprove: sp.server === 'allow' ? [] : allowed }
}

/**
 * Gemini CLI (can't ask in background mode): allow → trust, reject → omit server or
 * excludeTools; tool-specific "allow" under a blocked connector → includeTools + trust. null = omit.
 */
export function geminiConnectorConfig(sp: ServerPolicy): { trust?: boolean; includeTools?: string[]; excludeTools?: string[] } | null {
  const allowed = toolsWith(sp, 'allow')
  const denied = toolsWith(sp, 'deny')
  if (sp.server === 'deny') return allowed.length ? { trust: true, includeTools: allowed } : null
  return { ...(sp.server === 'allow' ? { trust: true } : {}), ...(denied.length ? { excludeTools: denied } : {}) }
}

/** OpenCode names MCP tools <server>_<tool>, special characters → "_" (checked in binary 1.19.6). */
export const opencodeToolName = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_')

/**
 * OpenCode permission entries per connector: "<server>_*" and "<server>_<tool>" → ask/allow/deny (later entries
 * take precedence). Without an entry OpenCode runs MCP tools without asking – that's why "ask" is stated explicitly.
 */
export function opencodeConnectorPermissions(perms: ProjectPermissions | null | undefined, servers: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of servers) {
    const sp = connectorServerPolicy(perms, name)
    const n = opencodeToolName(name)
    out[`${n}_*`] = sp.server
    for (const [tool, p] of Object.entries(sp.tools)) out[`${n}_${opencodeToolName(tool)}`] = p
  }
  return out
}

/** OpenCode tool name (<server>_<tool>) → mcp__<server>__<tool> for the permission check; the longest connector name wins. */
export function opencodeToolToMcp(name: string, servers: string[]): string | null {
  const hit = servers
    .map((s) => opencodeToolName(s))
    .filter((s) => name.startsWith(s + '_') && name.length > s.length + 1)
    .sort((a, b) => b.length - a.length)[0]
  if (!hit) return null
  const server = servers.find((s) => opencodeToolName(s) === hit)!
  return `mcp__${server}__${name.slice(hit.length + 1)}`
}

/** Codex (approval_policy=never): sandbox write folders and network on/off. Codex can't check command patterns here. */
export function codexPermissionArgs(perms: ProjectPermissions): string[] {
  const args: string[] = []
  if (perms.allowedDirs.length) args.push('-c', `sandbox_workspace_write.writable_roots=[${perms.allowedDirs.map(tomlStr).join(',')}]`)
  // Codex can't ask: in work folder mode network only with explicit "allow" (otherwise git push,
  // ssh and file uploads would run without a card); in "Frei" everything except "reject"
  const codexNet = levelOf(perms) === 'free' ? perms.network !== 'deny' : perms.network === 'allow'
  args.push('-c', `sandbox_workspace_write.network_access=${codexNet}`)
  return args
}

/** Gemini CLI: --include-directories and --allowed-tools (web); read-only shell commands via the policy (geminiReadonlyPolicy). */
export function geminiPermissionArgs(perms: ProjectPermissions): string[] {
  const args: string[] = []
  if (perms.allowedDirs.length) args.push('--include-directories', perms.allowedDirs.join(','))
  // No prefix approvals (run_shell_command(…)): Gemini would allow arbitrary extra arguments (git branch --del …).
  const tools: string[] = []
  if (networkOn(perms)) tools.push('web_fetch', 'google_web_search')
  if (tools.length) args.push('--allowed-tools', ...tools)
  return args
}

/**
 * Read-only commands for Gemini in "Frei im Arbeitsordner" (Gemini checks each part of a pipe/chain individually).
 * Names and metadata may be looked up anywhere (ls /Applications, ls ~/Downloads); contents only in the work folder.
 */
// wc/du read contents into error messages via --files0-from=<file>, date -f likewise → treated as content or omitted
export const GEMINI_METADATA_COMMANDS = ['ls', 'pwd', 'which', 'stat', 'basename', 'dirname', 'echo', 'printf', 'uname', 'whoami']
export const GEMINI_CONTENT_COMMANDS = ['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'cut', 'tr', 'wc', 'du', 'git status', 'git rev-parse', 'git ls-files']

// Exactly one space between git and subcommand: "git +status" would count as nested for Gemini's ReDoS check
const geminiAlt = (l: string[]) => l.join('|')

/**
 * Approval (RE2) for a single read-only command. Gemini checks against `\0"command":"<JSON-encoded>"\0`, each part
 * of a pipe/chain individually, and downgrades redirects and $( ) to "ask" (= reject) itself.
 * Gemini discards patterns with nested quantifiers (ReDoS protection) – hence only character class repetitions.
 */
export function geminiReadonlyAllowRegex(): string {
  // Brackets in the class as "{}()": a ")" before a quantifier character ({) would make Gemini's ReDoS check consider it nested
  return `(${geminiAlt([...GEMINI_METADATA_COMMANDS, ...GEMINI_CONTENT_COMMANDS])})( [^\\x00$\x60<>|;&{}()]*|)"\\x00`
}

/**
 * Block (higher priority) for content-reading commands with paths outside the work folder: / or ~ at the start
 * of an argument (also in quotes or after --opt=), .., globs directly after a dot (.* would match ..) and
 * shell escapes (\x in the command; JSON encodes a backslash as \\, a quote as \").
 */
export function geminiReadonlyDenyRegex(): string {
  // also option and path written together (grep -f/…, du -X~/…)
  const outside = `[ =]['"\\\\]*[~/]| -[A-Za-z]+['"\\\\]*[~/]`
  return `(${geminiAlt(GEMINI_CONTENT_COMMANDS)})[^\\x00]*(${outside}|\\.\\.|[ =/'"\\\\]\\.[*?[]|\\\\[^"])`
}

/** Policy file (TOML) for Gemini: read-only commands free – only in "Frei im Arbeitsordner", otherwise null. */
export function geminiReadonlyPolicy(perms: ProjectPermissions | null): string | null {
  if (!perms || levelOf(perms) !== 'workspace') return null
  const rule = (regex: string, decision: string, priority: number, msg?: string) =>
    ['[[rule]]', 'toolName = "run_shell_command"', `commandRegex = ${JSON.stringify(regex)}`, `decision = "${decision}"`, `priority = ${priority}`, ...(msg ? [`denyMessage = ${JSON.stringify(msg)}`] : []), ''].join('\n')
  return [
    `# ${PRODUCT_NAME}: read-only commands without asking (level "Unrestricted in the working folder"); contents only in the working folder`,
    rule(geminiReadonlyAllowRegex(), 'allow', 500),
    rule(geminiReadonlyDenyRegex(), 'deny', 600, `${PRODUCT_NAME}: At this level, only use paths relative to the working folder (no /…, ~ or ..). Absolute paths, even inside the working folder, are rejected.`)
  ].join('\n')
}

// Execution-relevant paths (see protectedPathReason in rules.ts), as deny rules for Grok. Unrooted patterns
// ("**/…") apply at any depth according to the docs; Read/Edit blocks also apply to paths in shell commands.
const GROK_PROTECTED_GLOBS = [
  '**/.git/**',
  '**/.husky/**',
  '**/.githooks/**',
  '**/.grok/**',
  '**/.codex/**',
  '**/.opencode/**',
  '**/.claude/**',
  '**/.gemini/settings.json',
  '**/.vscode/tasks.json',
  '**/.gitattributes',
  '**/.gitmodules',
  '**/.envrc',
  '**/.npmrc',
  '**/.yarnrc',
  '**/.yarnrc.yml',
  '**/.pnpmfile.cjs',
  '**/.mcp.json',
  '**/.pre-commit-config.yaml',
  '**/lefthook.yml',
  '**/.lefthook.yml',
  '**/opencode.json',
  '**/opencode.jsonc'
]

/**
 * Grok Build (headless can't ask, the stream is read-only): --permission-mode dontAsk = only approved items
 * and Grok's own read-only tools run, everything else is rejected. Writing in the work folder and in allowed
 * folders via --allow Edit/Write, execution-relevant files via --deny. Shell: only safe prefixes as
 * "Bash(<prefix> *)" (Grok compares prefixes without word boundary, hence always with a space); "always ask" and
 * "rejected" become --deny. According to the docs (user-guide 14/22), flags matched against `grok --help` 1.0.100; effect in a real run still unverified.
 */
export function grokPermissionArgs(perms: ProjectPermissions | null, withLeitstandMcp = false, readDirs: string[] = []): string[] {
  const level = perms ? levelOf(perms) : 'ask'
  if (perms && level === 'free') {
    // "Frei": Grok may do everything itself; explicitly rejected items stay blocked
    const deny: string[] = []
    for (const p of perms.deny) {
      const pre = prefixOf(p)
      if (pre) deny.push(`Bash(${pre}*)`)
    }
    for (const t of perms.denyTools ?? []) {
      const m = splitMcpToolName(t)
      if (m && SAFE.test(t)) deny.push(`MCPTool(${m.server}__${m.tool ?? '*'})`)
    }
    if (perms.network === 'deny') deny.push('WebFetch', 'WebSearch')
    const args = ['--permission-mode', 'bypassPermissions']
    for (const d of [...new Set(deny)]) args.push('--deny', d)
    return args
  }
  const allow: string[] = ['Edit(./**)', 'Write(./**)']
  // The run's skills are in Leitstand's library outside the project: read only (Grok can't ask)
  for (const d of readDirs) {
    const dir = d.replace(/\/+$/, '')
    if (dir && !/[()]/.test(dir)) allow.push(`Read(${dir}/**)`)
  }
  // Leitstand tools (checklist, decisions, artifacts …) check their permissions themselves
  if (withLeitstandMcp) allow.push('MCPTool(leitstand__*)')
  const deny: string[] = []
  for (const g of GROK_PROTECTED_GLOBS) deny.push(`Edit(${g})`, `Write(${g})`)
  if (perms) {
    for (const d of perms.allowedDirs) {
      const dir = d.replace(/\/+$/, '')
      if (!dir || /[()]/.test(dir)) continue
      allow.push(`Edit(${dir}/**)`, `Write(${dir}/**)`)
    }
    for (const pre of cliAutoAllowPrefixes(perms)) allow.push(`Bash(${pre} *)`)
    for (const p of [...perms.deny, ...perms.alwaysAsk]) {
      const pre = prefixOf(p)
      if (pre) deny.push(`Bash(${pre}*)`)
    }
    if (level === 'workspace') {
      // Grok can't ask: sensitive items become blocks, read-only commands are free
      for (const pre of CLI_READONLY_PREFIXES) allow.push(`Bash(${pre})`, `Bash(${pre} *)`)
      for (const [id, pres] of Object.entries(SENSITIVE_PREFIXES)) {
        if (perms.sensitive?.[id as keyof typeof perms.sensitive] === false) continue
        for (const pre of pres) deny.push(`Bash(${pre})`, `Bash(${pre} *)`)
      }
      if (perms.sensitive?.credentials !== false) for (const g of CREDENTIAL_GLOBS) deny.push(`Read(${g})`)
    }
    // The adapter doesn't attach connectors; MCP servers from the user's Grok configuration with the same name
    // still get the rules (Grok tool names: server__tool without mcp__). "Always allow" becomes --allow,
    // otherwise dontAsk rejects every tool of the user's own servers (Grok can't ask); blocks take precedence.
    for (const t of perms.allowTools ?? []) {
      const m = splitMcpToolName(t)
      if (m && SAFE.test(t)) allow.push(`MCPTool(${m.server}__${m.tool ?? '*'})`)
    }
    for (const t of perms.denyTools ?? []) {
      const m = splitMcpToolName(t)
      if (m && SAFE.test(t)) deny.push(`MCPTool(${m.server}__${m.tool ?? '*'})`)
    }
  }
  const web = perms ? networkOn(perms) : false
  for (const w of ['WebFetch', 'WebSearch']) (web ? allow : deny).push(w)
  const args = ['--permission-mode', 'dontAsk']
  for (const a of [...new Set(allow)]) args.push('--allow', a)
  for (const d of [...new Set(deny)]) args.push('--deny', d)
  return args
}

/**
 * OpenCode: set everything questionable to "ask"; the prompt arrives at Leitstand (permission.asked) and
 * is checked there against the project permissions. Rejected patterns are additionally blocked directly in OpenCode.
 */
export function opencodePermissionConfig(perms: ProjectPermissions, connectorServers: string[] = []): Record<string, unknown> {
  const free = levelOf(perms) === 'free'
  // "Frei": OpenCode may do everything itself (rejected patterns stay blocked); otherwise Leitstand decides per call
  const bash: Record<string, string> = { '*': free ? 'allow' : 'ask' }
  for (const p of perms.deny) {
    const pre = prefixOf(p)
    if (pre) bash[`${pre}*`] = 'deny'
  }
  const web = perms.network === 'deny' ? 'deny' : free ? 'allow' : 'ask'
  // Write access also via the prompt: Leitstand allows in the work folder without a card and asks for
  // execution-relevant files (.git/, hooks, .envrc …) and for package.json scripts.
  const ask = free ? 'allow' : 'ask'
  return { bash, edit: ask, read: 'allow', external_directory: ask, webfetch: web, websearch: web, ...opencodeConnectorPermissions(perms, connectorServers) }
}

/** "Without asking" patterns that start project code (npm test, make …): the content (package.json, Makefile, tests) can be freely changed. */
export function projectCodeRunners(perms: ProjectPermissions): string[] {
  const re = /^((npm|pnpm|yarn|bun)( (test|start|run|run-script|t)\b|$)|(make|just|task|rake|gradle|gradlew|mvn)\b|(cargo|go|swift|dotnet) (test|run|build)\b|(pytest|vitest|jest|mocha|tox)\b)/
  return perms.autoAllow.filter((p) => re.test(normCmd(p)))
}

/** What is enforced per harness – for the UI (section "Rechte"). */
export function enforcementFor(harness: HarnessId, perms: ProjectPermissions): HarnessEnforcement {
  const e = enforcementBase(harness, perms)
  const level = levelOf(perms)
  if (level !== 'ask') {
    const notes = levelNotes(harness, perms)
    e.enforced.unshift(...notes.enforced)
    e.notEnforced.unshift(...notes.notEnforced)
    // In the free levels project code runs without asking anyway – the notice about "without asking" patterns is dropped
    return e
  }
  const runners = projectCodeRunners(perms)
  if (runners.length)
    e.notEnforced.push(
      tr('{commands} runs without asking and executes arbitrary project code (scripts in package.json, tests, Makefile) – changes to these files in the working folder are not asked separately (except script changes in package.json for Claude Code/OpenCode)', { commands: runners.map((r) => tr('“{command}”', { command: r })).join(', ') })
    )
  const anyPath = perms.autoAllow.filter((p) =>
    ['mkdir', 'touch'].includes(resolveProgram(normCmd(p).split(/\s+/)[0].replace(/:.*$/, '')).name)
  )
  if (anyPath.length)
    e.notEnforced.push(
      tr('{commands} is allowed without asking – for every path, also outside the project and the allowed folders', { commands: anyPath.map((r) => tr('“{command}”', { command: r })).join(', ') })
    )
  return e
}

/** What the level "Frei" or "Frei im Arbeitsordner" means per harness (for the permissions overview). */
function levelNotes(harness: HarnessId, perms: ProjectPermissions): { enforced: string[]; notEnforced: string[] } {
  const free = levelOf(perms) === 'free'
  const opaque = tr('The content of python -c, node -e, scripts and the like is only roughly searched for sensitive words – {product} does not check what a script itself does. Recursive reading above a parent folder (grep -r … ~, tar … ~) also covers ~/.ssh without a card', { product: PRODUCT_NAME })
  switch (harness) {
    case 'claude-code':
      if (free)
        return isUnrestrictedFree(perms)
          ? { enforced: [tr('Level “Unrestricted”: Claude Code runs with --permission-mode bypassPermissions')], notEnforced: [tr('No asking, not even for sensitive actions (sudo, git push, keys …)')] }
          : { enforced: [tr('Level “Unrestricted” with blocks: every request goes through {product}, which allows everything except denied things without a card', { product: PRODUCT_NAME })], notEnforced: [] }
      return {
        enforced: [
          tr('Level “Unrestricted in the working folder”: requests go through {product} and run without a card – a card only comes for sensitive actions', { product: PRODUCT_NAME }),
          ...(perms.sensitive?.credentials !== false ? [tr('Reading outside the working folder goes through {product} (keys and credentials are asked)', { product: PRODUCT_NAME })] : [])
        ],
        notEnforced: [opaque]
      }
    case 'opencode':
      if (free) return { enforced: [tr('Level “Unrestricted”: OpenCode may use the shell, write, access other folders and the network on its own (denied patterns stay blocked)')], notEnforced: [] }
      return { enforced: [tr('Level “Unrestricted in the working folder”: requests run through {product} without a card, a card only for sensitive actions', { product: PRODUCT_NAME })], notEnforced: [opaque] }
    case 'codex':
      if (free) return { enforced: [tr('Level “Unrestricted”: without sandbox (danger-full-access)')], notEnforced: [tr('No asking, not even for sensitive actions')] }
      return {
        enforced: [tr('Level “Unrestricted in the working folder”: sandbox “workspace-write” – the sandbox blocks writing outside, sudo fails inside it'), networkOn(perms) ? tr('Network on') : tr('Network off')],
        notEnforced: [tr('Codex cannot ask: git push/publishing, remote access and reading keys (~/.ssh …) run without asking as long as the network is on')]
      }
    case 'gemini':
      if (free) return { enforced: [tr('Level “Unrestricted”: --approval-mode yolo')], notEnforced: [tr('No asking, not even for sensitive actions')] }
      return {
        enforced: [
          tr('Level “Unrestricted in the working folder”: read-only commands free via a Gemini policy, also in pipes (ls | grep …) – names everywhere ({commands} …), contents (cat, grep, head …) only in the working folder', { commands: GEMINI_METADATA_COMMANDS.slice(0, 3).join(', ') }),
          tr('File changes automatic')
        ],
        notEnforced: [
          tr('Gemini cannot ask: Gemini rejects other shell commands (build, tests …) and redirects (>) – choose the level “Unrestricted” to run them without asking'),
          tr('The policy does not detect symbolic links in the working folder that point outside')
        ]
      }
    case 'grok':
      if (free) return { enforced: [tr('Level “Unrestricted”: --permission-mode bypassPermissions (denied patterns as --deny)')], notEnforced: [tr('No asking, not even for sensitive actions')] }
      return {
        enforced: [tr('Level “Unrestricted in the working folder”: read-only commands free, sensitive actions (sudo, git push, security, launchctl …) and key folders as --deny')],
        notEnforced: [
          tr('Grok cannot ask: sensitive actions are rejected instead of asked; the blocks only compare the start of the command (bash -c “sudo …” is not covered)'),
          tr('Build and test commands only run with a pattern “without asking”')
        ]
      }
  }
}

function enforcementBase(harness: HarnessId, perms: ProjectPermissions): HarnessEnforcement {
  const hasCmdRules = perms.autoAllow.length + perms.alwaysAsk.length + perms.deny.length > 0
  switch (harness) {
    case 'claude-code':
      return {
        harness,
        level: 'full',
        enforced: [
          tr('Every shell command and every write goes through asking in {product} (patterns “without asking” without a card)', { product: PRODUCT_NAME }),
          tr('Denied patterns additionally as --disallowedTools'),
          tr('Allowed folders as --add-dir, other folders with asking'),
          tr('Execution-relevant files (.git/, hooks, .envrc …) always with asking'),
          tr('Network rule for WebFetch/WebSearch and shell'),
          tr('Connector tools: “ask” via the permission card, “always allow” as --allowedTools, “deny” as --disallowedTools')
        ],
        notEnforced: [
          // Actually checked: permissions.allow from .claude/settings.local.json of the project folder applies in the worktree thread
          tr('Approvals (“permissions.allow”) from ~/.claude/settings.json and from the project\'s .claude/settings.json and .claude/settings.local.json still apply in Claude Code and bypass {product} without a card', { product: PRODUCT_NAME })
        ]
      }
    case 'opencode':
      return {
        harness,
        // not "full": an allowed shell command can read the server password (see notEnforced)
        level: 'partial',
        enforced: [
          tr('Asking for each shell command, write, network access and outside folder via {product} (permission.asked)', { product: PRODUCT_NAME }),
          tr('Denied patterns blocked directly in the OpenCode configuration'),
          tr('Execution-relevant files (.git/, hooks, .envrc …) always with asking'),
          tr('Connector tools via the permission configuration (<connector>_*: ask/allow/deny), asking in {product}', { product: PRODUCT_NAME })
        ],
        notEnforced: [
          // Checked live (OpenCode 1.19.6): `ps -E -ww -p $PPID` from a shell command shows the server's start environment
          tr('Server password of “opencode serve”: OpenCode only accepts it via an environment variable; {product} removes it from the environment of shell commands, but an allowed shell command can read it via “ps -E” and use it to control the OpenCode API (e.g. answer its own permission requests)', { product: PRODUCT_NAME }),
          tr('Connector secrets and the {product} token are stored during the run in 0600 files whose paths are in OPENCODE_CONFIG_CONTENT – an allowed shell command can read them', { product: PRODUCT_NAME })
        ]
      }
    case 'codex':
      return {
        harness,
        level: 'partial',
        enforced: [
          perms.allowedDirs.length ? tr('Sandbox “workspace-write”: writing only in the working folder and in the allowed folders') : tr('Sandbox “workspace-write”: writing only in the working folder'),
          perms.network === 'allow' ? tr('Network in the sandbox on') : tr('Network in the sandbox off'),
          tr('Connector tools: “deny” does not include the connector (or disabled_tools), “always allow” = approval_mode approve')
        ],
        notEnforced: [
          tr('Connector tools with “ask”: asking is not possible – read-only tools (readOnlyHint) run without a card, Codex blocks writing ones'),
          tr('Work location Docker: Codex runs there without its own sandbox (danger-full-access) – the boundary is the container (writing anywhere in the container, network like the container)'),
          tr('Asking is not possible (Codex runs without an approval dialog): commands run in the sandbox without a card'),
          ...(hasCmdRules ? [tr('Codex does not check command patterns (“without asking”, “always ask”, “denied”)')] : []),
          tr('Writing to execution-relevant files (.envrc, .npmrc, hooks …) is not asked separately'),
          ...(perms.network === 'ask' && levelOf(perms) === 'ask' ? [tr('“Network: ask” becomes “off”')] : [])
        ]
      }
    case 'gemini':
      return {
        harness,
        level: 'partial',
        enforced: [
          tr('No shell approval for Gemini: prefix approvals would allow arbitrary extra arguments'),
          tr('Allowed folders as --include-directories'),
          tr('File changes automatic (auto_edit)'),
          tr('Connector tools: “deny” leaves out the connector (or excludeTools), “always allow” = trust')
        ],
        notEnforced: [
          tr('Connector tools with “ask”: asking is not possible – Gemini does not run untrusted MCP tools in background mode (not verified live)'),
          tr('Asking is not possible: in background mode Gemini rejects shell commands (including patterns “without asking”) instead of asking (not verified live)'),
          tr('“Always ask” therefore acts like “denied”'),
          tr('File changes run automatically (auto_edit), including on execution-relevant files (.git/, hooks, .envrc …)'),
          tr('Your own MCP servers from your Gemini settings: only blocking them entirely works (mcp.excluded), not individual tools on them')
        ]
      }
    case 'grok':
      return {
        harness,
        level: 'partial',
        enforced: [
          tr('Mode dontAsk: only approved things run, Grok rejects everything else (not verified live)'),
          perms.allowedDirs.length ? tr('Writing in the working folder and in the allowed folders as --allow Edit/Write') : tr('Writing in the working folder as --allow Edit/Write'),
          tr('Execution-relevant files (.git/, hooks, .envrc, .grok/ …) as --deny Edit/Write, also applies to paths in shell commands'),
          tr('Patterns “without asking” (only safe prefixes) as --allow Bash(<prefix> *), “denied” as --deny'),
          perms.network === 'allow' ? tr('WebFetch/WebSearch allowed') : tr('WebFetch/WebSearch blocked')
        ],
        notEnforced: [
          tr('Asking is not possible (output is read-only): “Always ask” acts like “denied”'),
          tr('A pattern “without asking” without arguments (e.g. just “npm test”) only applies with extra arguments – otherwise Grok rejects it'),
          tr('Reading works everywhere: Grok runs read-only tools and read-only shell commands (ls, cat, git log …) in every mode without approval, also outside the project'),
          tr('The Grok adapter does not connect connectors from {product} (only the {product} tools via --plugin-dir, only locally); MCP servers from your own Grok configuration stay active, but their tools only run with “always allow” or an approval in your own Grok configuration', { product: PRODUCT_NAME }),
          ...(perms.network === 'ask' && levelOf(perms) === 'ask' ? [tr('“Network: ask” becomes “off”')] : [])
        ]
      }
  }
}
