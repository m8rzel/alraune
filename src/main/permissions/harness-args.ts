// Projekt-Rechte auf die Optionen der einzelnen CLIs abbilden – rein funktional (testbar).
// Claude Code und OpenCode fragen je Aufruf beim Leitstand nach (volle Durchsetzung: Shell und Schreibzugriffe
// gehen alle über die Rechte-Abfrage, die CLIs bekommen keine Pauschalfreigabe für Befehle).
// Codex und Gemini CLI können im Hintergrundbetrieb nicht nachfragen → nur Sandbox/Listen, ehrlich benannt.
import type { HarnessEnforcement, ProjectPermissions } from '@shared/api/phase2'
import type { HarnessId } from '@shared/types'
import { serverPolicy, splitMcpToolName, type ServerPolicy } from '@shared/connector-policy'
import { levelOf } from './levels'
import { isBlanketProgram, isNetworkCommand, isSimpleCommand, lexWords, normCmd, resolveProgram } from './rules'
import { PRODUCT_NAME } from '@shared/brand'
import { t as tr } from '@shared/i18n'

/** Stufe „Frei“ ohne jede Sperre (keine abgelehnten Muster/Werkzeuge, Netzwerk nicht „ablehnen“)? Dann darf die CLI alles selbst. */
export function isUnrestrictedFree(perms: ProjectPermissions): boolean {
  return levelOf(perms) === 'free' && perms.deny.length === 0 && (perms.denyTools ?? []).length === 0 && perms.network !== 'deny'
}

/** Netzwerk für CLIs ohne Rückfrage: in „Nachfragen“ nur bei „erlauben“, in den freien Stufen außer bei „ablehnen“. */
const networkOn = (perms: ProjectPermissions) => (levelOf(perms) === 'ask' ? perms.network === 'allow' : perms.network !== 'deny')

/**
 * Nur lesende Befehle ohne Optionen, die Programme starten oder Dateien schreiben – für CLIs, die nicht nachfragen
 * können (Gemini, Grok) in der Stufe „Frei im Arbeitsordner“. Bewusst ohne cat/head/tail/grep: die CLIs vergleichen nur
 * den Anfang und könnten damit Schlüssel (~/.ssh …) lesen.
 */
// echo fehlt bewusst: ein Präfix-Vergleich ließe „echo … >> ~/.zshrc“ durch
export const CLI_READONLY_PREFIXES = ['ls', 'pwd', 'which', 'file', 'stat', 'wc', 'git status', 'git rev-parse', 'git ls-files']

/** Schlüssel und Anmeldedaten als Pfad-Muster (Grok --deny Read(…)). */
const CREDENTIAL_GLOBS = ['~/.ssh/**', '~/.aws/**', '~/.gnupg/**', '~/.netrc', '~/.git-credentials', '~/.pypirc', '~/.npmrc', '~/.docker/config.json', '~/.kube/**', '~/.config/gh/**', '~/.config/gcloud/**', '~/Library/Keychains/**']

/** Heikle Befehle als Präfix-Sperren für CLIs ohne Rückfrage (Grok); Wrapper (bash -c …) fängt das nicht ab – ehrlich benannt. */
const SENSITIVE_PREFIXES: Record<string, string[]> = {
  sudo: ['sudo', 'doas', 'su', 'pkexec'],
  publish: ['git push', 'npm publish', 'pnpm publish', 'yarn publish', 'cargo publish', 'docker push', 'gh release', 'gh pr merge'],
  credentials: ['security'],
  system: ['defaults write', 'defaults delete', 'launchctl', 'systemsetup', 'networksetup', 'pmset', 'csrutil', 'nvram', 'tccutil', 'crontab'],
  remote: ['ssh', 'scp', 'sftp']
}

const SAFE = /^[^,()]+$/

/** Ein Muster „ohne Rückfrage“ darf nicht als CLI-Freigabe raus, wenn es ein „immer fragen“/„abgelehnt“-Muster mit abdeckt. */
export function coversStricter(pattern: string, perms: ProjectPermissions): boolean {
  const p = normCmd(pattern).replace(/\s*\*$/, '')
  return [...perms.alwaysAsk, ...perms.deny].some((x) => {
    const s = normCmd(x)
    return s === p || s.startsWith(p + ' ') || p === ''
  })
}

/** Muster ohne Platzhalter oder mit „*“ nur am Ende → Präfix; sonst null (bleibt der Rückfrage überlassen). */
function prefixOf(pattern: string): string | null {
  const p = normCmd(pattern)
  if (!SAFE.test(p)) return null
  if (!p.includes('*')) return p
  const m = /^(.*?)\s*\*$/.exec(p)
  return m && !m[1].includes('*') && m[1] ? m[1] : null
}

// Programme, deren Optionen Befehle starten oder Dateien schreiben (git diff --output, find -exec, rg --pre …).
// Die CLIs vergleichen nur den Anfang des Befehls → solche Muster nie als CLI-Freigabe, sondern über die Rückfrage.
const OPTION_RISKY_PROGRAMS = new Set(['find', 'rg', 'fd', 'tar', 'gtar', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'docker', 'podman', 'kubectl', 'oc', 'sed', 'gsed', 'awk', 'xargs', 'make', 'gmake'])
// git-Unterbefehle ohne Optionen, die Programme starten, Dateien schreiben oder Zweige löschen
const GIT_CLI_SAFE = new Set(['status', 'rev-parse', 'ls-files', 'describe', 'merge-base', 'blame', 'cat-file'])

/** Darf ein Präfix als Pauschalfreigabe an eine CLI gehen (keine gefährlichen Optionen möglich)? */
export function isCliSafePrefix(pre: string): boolean {
  const words = lexWords(pre)
  if (!words.length || words.some((w) => w.dyn)) return false
  const first = words[0].text
  // Pfade (/usr/bin/x, ./x) und \x vergleicht die CLI wörtlich → nicht freigeben
  if (first.includes('/') || first.startsWith('\\')) return false
  const name = resolveProgram(first).name.toLowerCase()
  if (isBlanketProgram(name) || OPTION_RISKY_PROGRAMS.has(name)) return false
  if (name === 'git') return words.length >= 2 && GIT_CLI_SAFE.has(words[1].text)
  return true
}

/** Shell-Muster, die eine CLI ohne Rückfrage freigeben darf. */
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
  /** Rechte-Modus für Claude Code (fehlt = „default“ mit Rückfrage über den Leitstand). */
  permissionMode?: 'bypassPermissions' | 'default'
  /**
   * Read/Glob/Grep nicht vorab erlauben: Lesen außerhalb des Arbeitsordners geht dann über permission_request, damit der
   * Leitstand Schlüssel und Anmeldedaten (~/.ssh …) fragen kann („Frei im Arbeitsordner“). Im Arbeitsordner liest
   * Claude Code ohnehin ohne Rückfrage.
   */
  readsViaLeitstand?: boolean
}

/**
 * Claude Code: --allowedTools Bash(muster:*) (nur sichere Präfixe; mit Leitstand-MCP lässt buildClaudeArgs sie weg,
 * dann geht jeder Befehl über permission_request), --disallowedTools für Abgelehntes, --add-dir für erlaubte Ordner.
 */
export function claudePermissionArgs(perms: ProjectPermissions, bypassAllowed = true): ClaudePermissionArgs {
  // Exakt (ohne „:*“): Claude lässt dann keine Zusatzargumente zu. Mit Leitstand-MCP lässt buildClaudeArgs Bash(…) ganz weg.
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
  // Connector-Rechte: „ablehnen“ als --disallowedTools. Einen ganzen Connector nur sperren, wenn keines seiner Werkzeuge
  // einzeln erlaubt ist (Claude: Sperre geht vor Freigabe) – sonst lehnt die Rückfrage (permission_request) den Rest ab.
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

// ---------- Connector-Werkzeuge (MCP-Server des Nutzers) je CLI ----------

/** Werkzeugnamen, die eine Regel haben. */
const toolsWith = (sp: ServerPolicy, p: string) => Object.entries(sp.tools).filter(([, v]) => v === p).map(([k]) => k)

/** Connector-Regel für die Abbildung; ohne Projekt-Rechte (Tests ohne Kontext): „fragen“. */
export function connectorServerPolicy(perms: ProjectPermissions | null | undefined, server: string): ServerPolicy {
  return serverPolicy(perms ?? null, server)
}

/**
 * Codex (approval_policy=never, kann nicht nachfragen): geprüft mit codex 0.178.0.
 * Standard „auto“ lässt nur Werkzeuge mit readOnlyHint durch und blockiert den Rest („requires approval, but approval
 * policy is never“); „approve“ lässt alle durch. Abbildung: erlauben → approve, fragen → auto (lesend ja, schreibend
 * blockiert), ablehnen → Connector nicht einbinden bzw. disabled_tools. null = Connector weglassen.
 */
export function codexConnectorConfig(sp: ServerPolicy): { enabledTools?: string[]; disabledTools: string[]; defaultApproval: 'approve' | 'auto'; toolApprove: string[] } | null {
  const allowed = toolsWith(sp, 'allow')
  const denied = toolsWith(sp, 'deny')
  if (sp.server === 'deny') return allowed.length ? { enabledTools: allowed, disabledTools: [], defaultApproval: 'approve', toolApprove: [] } : null
  return { disabledTools: denied, defaultApproval: sp.server === 'allow' ? 'approve' : 'auto', toolApprove: sp.server === 'allow' ? [] : allowed }
}

/**
 * Gemini CLI (kann im Hintergrundbetrieb nicht nachfragen): erlauben → trust, ablehnen → Server weglassen bzw.
 * excludeTools; werkzeuggenaues „erlauben“ unter gesperrtem Connector → includeTools + trust. null = weglassen.
 */
export function geminiConnectorConfig(sp: ServerPolicy): { trust?: boolean; includeTools?: string[]; excludeTools?: string[] } | null {
  const allowed = toolsWith(sp, 'allow')
  const denied = toolsWith(sp, 'deny')
  if (sp.server === 'deny') return allowed.length ? { trust: true, includeTools: allowed } : null
  return { ...(sp.server === 'allow' ? { trust: true } : {}), ...(denied.length ? { excludeTools: denied } : {}) }
}

/** OpenCode benennt MCP-Werkzeuge <server>_<werkzeug>, Sonderzeichen → „_“ (geprüft im Binary 1.19.6). */
export const opencodeToolName = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_')

/**
 * OpenCode-permission-Einträge je Connector: „<server>_*“ und „<server>_<werkzeug>“ → ask/allow/deny (spätere Einträge
 * gehen vor). Ohne Eintrag führt OpenCode MCP-Werkzeuge ohne Rückfrage aus – deshalb steht „fragen“ ausdrücklich drin.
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

/** OpenCode-Werkzeugname (<server>_<werkzeug>) → mcp__<server>__<werkzeug> für die Rechteprüfung; längster Connector-Name gewinnt. */
export function opencodeToolToMcp(name: string, servers: string[]): string | null {
  const hit = servers
    .map((s) => opencodeToolName(s))
    .filter((s) => name.startsWith(s + '_') && name.length > s.length + 1)
    .sort((a, b) => b.length - a.length)[0]
  if (!hit) return null
  const server = servers.find((s) => opencodeToolName(s) === hit)!
  return `mcp__${server}__${name.slice(hit.length + 1)}`
}

/** Codex (approval_policy=never): Sandbox-Schreibordner und Netzwerk an/aus. Befehlsmuster kann Codex hier nicht prüfen. */
export function codexPermissionArgs(perms: ProjectPermissions): string[] {
  const args: string[] = []
  if (perms.allowedDirs.length) args.push('-c', `sandbox_workspace_write.writable_roots=[${perms.allowedDirs.map(tomlStr).join(',')}]`)
  // Codex kann nicht nachfragen: im Arbeitsordner-Modus Netz nur bei ausdrücklichem „erlauben“ (sonst liefen git push,
  // ssh und das Hochladen von Dateien ohne Karte); in „Frei“ alles außer „ablehnen“
  const codexNet = levelOf(perms) === 'free' ? perms.network !== 'deny' : perms.network === 'allow'
  args.push('-c', `sandbox_workspace_write.network_access=${codexNet}`)
  return args
}

/** Gemini CLI: --include-directories und --allowed-tools (Web); lesende Shell-Befehle über die Richtlinie (geminiReadonlyPolicy). */
export function geminiPermissionArgs(perms: ProjectPermissions): string[] {
  const args: string[] = []
  if (perms.allowedDirs.length) args.push('--include-directories', perms.allowedDirs.join(','))
  // Keine Präfix-Freigaben (run_shell_command(…)): Gemini ließe beliebige Zusatzargumente zu (git branch --del …).
  const tools: string[] = []
  if (networkOn(perms)) tools.push('web_fetch', 'google_web_search')
  if (tools.length) args.push('--allowed-tools', ...tools)
  return args
}

/**
 * Lesende Befehle für Gemini in „Frei im Arbeitsordner“ (Gemini prüft jeden Teil einer Pipe/Kette einzeln).
 * Namen und Metadaten dürfen überall nachgesehen werden (ls /Applications, ls ~/Downloads); Inhalte nur im Arbeitsordner.
 */
// wc/du lesen über --files0-from=<datei> Inhalte in Fehlermeldungen, date -f ebenso → als Inhalt behandelt bzw. weggelassen
export const GEMINI_METADATA_COMMANDS = ['ls', 'pwd', 'which', 'stat', 'basename', 'dirname', 'echo', 'printf', 'uname', 'whoami']
export const GEMINI_CONTENT_COMMANDS = ['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'cut', 'tr', 'wc', 'du', 'git status', 'git rev-parse', 'git ls-files']

// Genau ein Leerzeichen zwischen git und Unterbefehl: „git +status“ gälte für Geminis ReDoS-Prüfung als verschachtelt
const geminiAlt = (l: string[]) => l.join('|')

/**
 * Freigabe (RE2) für einen einzelnen lesenden Befehl. Gemini prüft gegen `\0"command":"<JSON-kodiert>"\0`, jeden Teil
 * einer Pipe/Kette einzeln, und stuft Umleitungen und $( ) selbst auf „nachfragen“ (= ablehnen) herunter.
 * Gemini verwirft Muster mit verschachtelten Quantoren (ReDoS-Schutz) – deshalb nur Zeichenklassen-Wiederholungen.
 */
export function geminiReadonlyAllowRegex(): string {
  // Klammern in der Klasse als „{}()“: ein „)“ vor einem Quantor-Zeichen ({) hielte Geminis ReDoS-Prüfung für verschachtelt
  return `(${geminiAlt([...GEMINI_METADATA_COMMANDS, ...GEMINI_CONTENT_COMMANDS])})( [^\\x00$\x60<>|;&{}()]*|)"\\x00`
}

/**
 * Sperre (höhere Priorität) für Inhalte lesende Befehle mit Pfaden außerhalb des Arbeitsordners: / oder ~ am Anfang
 * eines Arguments (auch in Anführungszeichen oder nach --opt=), .., Globs direkt nach einem Punkt (.* träfe ..) und
 * Shell-Escapes (\x im Befehl; JSON kodiert einen Backslash als \\, ein Anführungszeichen als \").
 */
export function geminiReadonlyDenyRegex(): string {
  // auch Option und Pfad zusammengeschrieben (grep -f/…, du -X~/…)
  const outside = `[ =]['"\\\\]*[~/]| -[A-Za-z]+['"\\\\]*[~/]`
  return `(${geminiAlt(GEMINI_CONTENT_COMMANDS)})[^\\x00]*(${outside}|\\.\\.|[ =/'"\\\\]\\.[*?[]|\\\\[^"])`
}

/** Richtliniendatei (TOML) für Gemini: lesende Befehle frei – nur in „Frei im Arbeitsordner“, sonst null. */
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

// Ausführungsrelevante Pfade (siehe protectedPathReason in rules.ts), für Grok als Deny-Regeln. Unverwurzelte Muster
// („**/…“) greifen laut Doku in jeder Tiefe; Read/Edit-Sperren gelten auch für Pfade in Shell-Befehlen.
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
 * Grok Build (headless kann nicht nachfragen, der Strom ist nur lesend): --permission-mode dontAsk = nur Freigegebenes
 * und Grok-eigene Nur-lese-Werkzeuge laufen, alles andere wird abgelehnt. Schreiben im Arbeitsordner und in erlaubten
 * Ordnern per --allow Edit/Write, ausführungsrelevante Dateien per --deny. Shell: nur sichere Präfixe als
 * „Bash(<präfix> *)“ (Grok vergleicht Präfixe ohne Wortgrenze, deshalb immer mit Leerzeichen); „immer fragen“ und
 * „abgelehnt“ werden zu --deny. Nach Doku (user-guide 14/22), Flags gegen `grok --help` 1.0.100 abgeglichen; Wirkung im echten Lauf noch ungeprüft.
 */
export function grokPermissionArgs(perms: ProjectPermissions | null, withLeitstandMcp = false, readDirs: string[] = []): string[] {
  const level = perms ? levelOf(perms) : 'ask'
  if (perms && level === 'free') {
    // „Frei“: Grok darf alles selbst; ausdrücklich Abgelehntes bleibt gesperrt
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
  // Skills des Laufs liegen in Leitstands Bibliothek außerhalb des Projekts: nur lesen (Grok kann nicht nachfragen)
  for (const d of readDirs) {
    const dir = d.replace(/\/+$/, '')
    if (dir && !/[()]/.test(dir)) allow.push(`Read(${dir}/**)`)
  }
  // Leitstand-Werkzeuge (Checkliste, Entscheidungen, Artefakte …) prüfen ihre Rechte selbst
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
      // Grok kann nicht nachfragen: Heikles wird zur Sperre, lesende Befehle sind frei
      for (const pre of CLI_READONLY_PREFIXES) allow.push(`Bash(${pre})`, `Bash(${pre} *)`)
      for (const [id, pres] of Object.entries(SENSITIVE_PREFIXES)) {
        if (perms.sensitive?.[id as keyof typeof perms.sensitive] === false) continue
        for (const pre of pres) deny.push(`Bash(${pre})`, `Bash(${pre} *)`)
      }
      if (perms.sensitive?.credentials !== false) for (const g of CREDENTIAL_GLOBS) deny.push(`Read(${g})`)
    }
    // Connectors bindet der Adapter nicht an; MCP-Server aus der Grok-Konfiguration des Nutzers mit gleichem Namen
    // bekommen die Regeln trotzdem (Grok-Werkzeugnamen: server__werkzeug ohne mcp__). „Immer erlauben“ wird zu --allow,
    // sonst lehnt dontAsk jedes Werkzeug der eigenen Server ab (Grok kann nicht nachfragen); Sperren gehen vor.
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
 * OpenCode: alles Fragwürdige auf „ask“ stellen; die Rückfrage kommt beim Leitstand an (permission.asked) und
 * wird dort gegen die Projekt-Rechte geprüft. Abgelehnte Muster zusätzlich direkt in OpenCode sperren.
 */
export function opencodePermissionConfig(perms: ProjectPermissions, connectorServers: string[] = []): Record<string, unknown> {
  const free = levelOf(perms) === 'free'
  // „Frei“: OpenCode darf alles selbst (abgelehnte Muster bleiben gesperrt); sonst entscheidet der Leitstand je Aufruf
  const bash: Record<string, string> = { '*': free ? 'allow' : 'ask' }
  for (const p of perms.deny) {
    const pre = prefixOf(p)
    if (pre) bash[`${pre}*`] = 'deny'
  }
  const web = perms.network === 'deny' ? 'deny' : free ? 'allow' : 'ask'
  // Schreibzugriffe ebenfalls über die Rückfrage: der Leitstand erlaubt im Arbeitsordner ohne Karte und fragt bei
  // ausführungsrelevanten Dateien (.git/, Hooks, .envrc …) und bei package.json-Skripten.
  const ask = free ? 'allow' : 'ask'
  return { bash, edit: ask, read: 'allow', external_directory: ask, webfetch: web, websearch: web, ...opencodeConnectorPermissions(perms, connectorServers) }
}

/** „Ohne Rückfrage“-Muster, die Projektcode starten (npm test, make …): der Inhalt (package.json, Makefile, Tests) ist frei änderbar. */
export function projectCodeRunners(perms: ProjectPermissions): string[] {
  const re = /^((npm|pnpm|yarn|bun)( (test|start|run|run-script|t)\b|$)|(make|just|task|rake|gradle|gradlew|mvn)\b|(cargo|go|swift|dotnet) (test|run|build)\b|(pytest|vitest|jest|mocha|tox)\b)/
  return perms.autoAllow.filter((p) => re.test(normCmd(p)))
}

/** Was je Harness durchgesetzt wird – für die Oberfläche (Abschnitt „Rechte“). */
export function enforcementFor(harness: HarnessId, perms: ProjectPermissions): HarnessEnforcement {
  const e = enforcementBase(harness, perms)
  const level = levelOf(perms)
  if (level !== 'ask') {
    const notes = levelNotes(harness, perms)
    e.enforced.unshift(...notes.enforced)
    e.notEnforced.unshift(...notes.notEnforced)
    // In den freien Stufen läuft Projektcode ohnehin ohne Rückfrage – der Hinweis zu „ohne Rückfrage“-Mustern entfällt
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

/** Was die Stufe „Frei“ bzw. „Frei im Arbeitsordner“ je Harness bedeutet (für die Rechte-Übersicht). */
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
          // Echt geprüft: permissions.allow aus .claude/settings.local.json des Projektordners greift im Worktree-Thread
          tr('Approvals (“permissions.allow”) from ~/.claude/settings.json and from the project\'s .claude/settings.json and .claude/settings.local.json still apply in Claude Code and bypass {product} without a card', { product: PRODUCT_NAME })
        ]
      }
    case 'opencode':
      return {
        harness,
        // nicht „full“: ein erlaubter Shell-Befehl kann das Server-Passwort lesen (siehe notEnforced)
        level: 'partial',
        enforced: [
          tr('Asking for each shell command, write, network access and outside folder via {product} (permission.asked)', { product: PRODUCT_NAME }),
          tr('Denied patterns blocked directly in the OpenCode configuration'),
          tr('Execution-relevant files (.git/, hooks, .envrc …) always with asking'),
          tr('Connector tools via the permission configuration (<connector>_*: ask/allow/deny), asking in {product}', { product: PRODUCT_NAME })
        ],
        notEnforced: [
          // Live geprüft (OpenCode 1.19.6): `ps -E -ww -p $PPID` aus einem Shell-Befehl zeigt die Start-Umgebung des Servers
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
