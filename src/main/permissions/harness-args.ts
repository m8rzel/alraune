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
    `# ${PRODUCT_NAME}: lesende Befehle ohne Rückfrage (Stufe „Frei im Arbeitsordner“); Inhalte nur im Arbeitsordner`,
    rule(geminiReadonlyAllowRegex(), 'allow', 500),
    rule(geminiReadonlyDenyRegex(), 'deny', 600, `${PRODUCT_NAME}: In dieser Stufe nur Pfade relativ zum Arbeitsordner verwenden (kein /…, ~ oder ..). Absolute Pfade, auch innerhalb des Arbeitsordners, werden abgelehnt.`)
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
      `${runners.map((r) => `„${r}“`).join(', ')} läuft ohne Rückfrage und führt dabei beliebigen Projektcode aus (Skripte in package.json, Tests, Makefile) – Änderungen an diesen Dateien im Arbeitsordner werden nicht eigens gefragt (außer Skript-Änderungen in package.json bei Claude Code/OpenCode)`
    )
  const anyPath = perms.autoAllow.filter((p) =>
    ['mkdir', 'touch'].includes(resolveProgram(normCmd(p).split(/\s+/)[0].replace(/:.*$/, '')).name)
  )
  if (anyPath.length)
    e.notEnforced.push(
      `${anyPath.map((r) => `„${r}“`).join(', ')} ist ohne Rückfrage erlaubt – für jeden Pfad, auch außerhalb des Projekts und der erlaubten Ordner`
    )
  return e
}

/** Was die Stufe „Frei“ bzw. „Frei im Arbeitsordner“ je Harness bedeutet (für die Rechte-Übersicht). */
function levelNotes(harness: HarnessId, perms: ProjectPermissions): { enforced: string[]; notEnforced: string[] } {
  const free = levelOf(perms) === 'free'
  const opaque = `Inhalt von python -c, node -e, Skripten u. ä. wird nur grob nach Heikel-Wörtern durchsucht – was ein Skript selbst tut, prüft ${PRODUCT_NAME} nicht. Rekursives Lesen über einem Elternordner (grep -r … ~, tar … ~) erfasst auch ~/.ssh ohne Karte`
  switch (harness) {
    case 'claude-code':
      if (free)
        return isUnrestrictedFree(perms)
          ? { enforced: ['Stufe „Frei“: Claude Code läuft mit --permission-mode bypassPermissions'], notEnforced: ['Keine Rückfrage, auch nicht bei Heiklem (sudo, git push, Schlüssel …)'] }
          : { enforced: [`Stufe „Frei“ mit Sperren: jede Anfrage geht über ${PRODUCT_NAME}, das alles außer Abgelehntem ohne Karte erlaubt`], notEnforced: [] }
      return {
        enforced: [
          `Stufe „Frei im Arbeitsordner“: Anfragen gehen über ${PRODUCT_NAME} und laufen ohne Karte – eine Karte kommt nur bei Heiklem`,
          ...(perms.sensitive?.credentials !== false ? [`Lesen außerhalb des Arbeitsordners geht über ${PRODUCT_NAME} (Schlüssel und Anmeldedaten werden gefragt)`] : [])
        ],
        notEnforced: [opaque]
      }
    case 'opencode':
      if (free) return { enforced: ['Stufe „Frei“: OpenCode darf Shell, Schreiben, fremde Ordner und Netzwerk selbst (abgelehnte Muster bleiben gesperrt)'], notEnforced: [] }
      return { enforced: [`Stufe „Frei im Arbeitsordner“: Anfragen laufen ohne Karte über ${PRODUCT_NAME}, Karte nur bei Heiklem`], notEnforced: [opaque] }
    case 'codex':
      if (free) return { enforced: ['Stufe „Frei“: ohne Sandbox (danger-full-access)'], notEnforced: ['Keine Rückfrage, auch nicht bei Heiklem'] }
      return {
        enforced: ['Stufe „Frei im Arbeitsordner“: Sandbox „workspace-write“ – Schreiben außerhalb blockiert die Sandbox, sudo scheitert darin', networkOn(perms) ? 'Netzwerk an' : 'Netzwerk aus'],
        notEnforced: ['Codex kann nicht nachfragen: git push/Veröffentlichen, Fernzugriff und Lesen von Schlüsseln (~/.ssh …) laufen ohne Rückfrage, solange das Netzwerk an ist']
      }
    case 'gemini':
      if (free) return { enforced: ['Stufe „Frei“: --approval-mode yolo'], notEnforced: ['Keine Rückfrage, auch nicht bei Heiklem'] }
      return {
        enforced: [
          `Stufe „Frei im Arbeitsordner“: lesende Befehle über eine Gemini-Richtlinie frei, auch in Pipes (ls | grep …) – Namen überall (${GEMINI_METADATA_COMMANDS.slice(0, 3).join(', ')} …), Inhalte (cat, grep, head …) nur im Arbeitsordner`,
          'Dateiänderungen automatisch'
        ],
        notEnforced: [
          'Gemini kann nicht nachfragen: andere Shell-Befehle (Build, Tests …) und Umleitungen (>) lehnt Gemini ab – zum Ausführen ohne Nachfrage die Stufe „Frei“ wählen',
          'Symbolische Links im Arbeitsordner, die nach außen zeigen, erkennt die Richtlinie nicht'
        ]
      }
    case 'grok':
      if (free) return { enforced: ['Stufe „Frei“: --permission-mode bypassPermissions (abgelehnte Muster als --deny)'], notEnforced: ['Keine Rückfrage, auch nicht bei Heiklem'] }
      return {
        enforced: ['Stufe „Frei im Arbeitsordner“: lesende Befehle frei, Heikles (sudo, git push, security, launchctl …) und Schlüssel-Ordner als --deny'],
        notEnforced: [
          'Grok kann nicht nachfragen: Heikles wird abgelehnt statt gefragt; die Sperren vergleichen nur den Befehlsanfang (bash -c „sudo …“ fällt nicht darunter)',
          'Build- und Testbefehle laufen nur mit Muster „ohne Rückfrage“'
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
          `Jeder Shell-Befehl und jeder Schreibzugriff geht über die Rückfrage bei ${PRODUCT_NAME} (Muster „ohne Rückfrage“ ohne Karte)`,
          'Abgelehnte Muster zusätzlich als --disallowedTools',
          'Erlaubte Ordner als --add-dir, andere Ordner mit Rückfrage',
          'Ausführungsrelevante Dateien (.git/, Hooks, .envrc …) immer mit Rückfrage',
          'Netzwerk-Regel für WebFetch/WebSearch und Shell',
          'Connector-Werkzeuge: „fragen“ über die Rückfrage-Karte, „immer erlauben“ als --allowedTools, „ablehnen“ als --disallowedTools'
        ],
        notEnforced: [
          // Echt geprüft: permissions.allow aus .claude/settings.local.json des Projektordners greift im Worktree-Thread
          `Freigaben („permissions.allow“) aus ~/.claude/settings.json sowie aus .claude/settings.json und .claude/settings.local.json des Projekts gelten in Claude Code weiter und laufen ohne Karte an ${PRODUCT_NAME} vorbei`
        ]
      }
    case 'opencode':
      return {
        harness,
        // nicht „full“: ein erlaubter Shell-Befehl kann das Server-Passwort lesen (siehe notEnforced)
        level: 'partial',
        enforced: [
          `Rückfrage je Shell-Befehl, Schreibzugriff, Netzwerk und Ordner außerhalb über ${PRODUCT_NAME} (permission.asked)`,
          'Abgelehnte Muster direkt in der OpenCode-Konfiguration gesperrt',
          'Ausführungsrelevante Dateien (.git/, Hooks, .envrc …) immer mit Rückfrage',
          `Connector-Werkzeuge über die permission-Konfiguration (<connector>_*: fragen/erlauben/ablehnen), Rückfrage bei ${PRODUCT_NAME}`
        ],
        notEnforced: [
          // Live geprüft (OpenCode 1.19.6): `ps -E -ww -p $PPID` aus einem Shell-Befehl zeigt die Start-Umgebung des Servers
          `Server-Passwort von „opencode serve“: OpenCode nimmt es nur per Umgebungsvariable; ${PRODUCT_NAME} entfernt es zwar aus der Umgebung der Shell-Befehle, ein erlaubter Shell-Befehl kann es aber per „ps -E“ lesen und damit die OpenCode-API steuern (z. B. eigene Rückfragen selbst beantworten)`,
          `Geheimnisse der Connectors und das ${PRODUCT_NAME}-Token liegen während des Laufs in 0600-Dateien, deren Pfade in OPENCODE_CONFIG_CONTENT stehen – ein erlaubter Shell-Befehl kann sie lesen`
        ]
      }
    case 'codex':
      return {
        harness,
        level: 'partial',
        enforced: [
          'Sandbox „workspace-write“: Schreiben nur im Arbeitsordner' + (perms.allowedDirs.length ? ' und in den erlaubten Ordnern' : ''),
          perms.network === 'allow' ? 'Netzwerk in der Sandbox an' : 'Netzwerk in der Sandbox aus',
          'Connector-Werkzeuge: „ablehnen“ bindet den Connector nicht ein (bzw. disabled_tools), „immer erlauben“ = approval_mode approve'
        ],
        notEnforced: [
          'Connector-Werkzeuge mit „fragen“: keine Rückfrage möglich – lesende Werkzeuge (readOnlyHint) laufen ohne Karte, schreibende blockiert Codex',
          'Arbeitsort Docker: Codex läuft dort ohne eigene Sandbox (danger-full-access) – die Grenze ist der Container (Schreiben überall im Container, Netzwerk wie der Container)',
          'Keine Rückfrage möglich (Codex läuft ohne Freigabe-Dialog): Befehle laufen in der Sandbox ohne Karte',
          ...(hasCmdRules ? ['Befehlsmuster („ohne Rückfrage“, „immer fragen“, „abgelehnt“) prüft Codex nicht'] : []),
          'Schreiben in ausführungsrelevante Dateien (.envrc, .npmrc, Hooks …) wird nicht eigens gefragt',
          ...(perms.network === 'ask' && levelOf(perms) === 'ask' ? ['„Netzwerk: fragen“ wird zu „aus“'] : [])
        ]
      }
    case 'gemini':
      return {
        harness,
        level: 'partial',
        enforced: [
          'Keine Shell-Freigabe an Gemini: Präfix-Freigaben ließen beliebige Zusatzargumente zu',
          'Erlaubte Ordner als --include-directories',
          'Dateiänderungen automatisch (auto_edit)',
          'Connector-Werkzeuge: „ablehnen“ lässt den Connector weg (bzw. excludeTools), „immer erlauben“ = trust'
        ],
        notEnforced: [
          'Connector-Werkzeuge mit „fragen“: keine Rückfrage möglich – Gemini führt nicht vertrauenswürdige MCP-Werkzeuge im Hintergrundbetrieb nicht aus (nicht live geprüft)',
          'Keine Rückfrage möglich: Shell-Befehle (auch Muster „ohne Rückfrage“) lehnt Gemini im Hintergrundbetrieb ab, statt zu fragen (nicht live geprüft)',
          '„Immer fragen“ wirkt dadurch wie „abgelehnt“',
          'Dateiänderungen laufen automatisch (auto_edit), auch an ausführungsrelevanten Dateien (.git/, Hooks, .envrc …)',
          'Eigene MCP-Server aus deinen Gemini-Einstellungen: nur ganz sperren wirkt (mcp.excluded), einzelne Werkzeuge daran nicht'
        ]
      }
    case 'grok':
      return {
        harness,
        level: 'partial',
        enforced: [
          'Modus dontAsk: nur Freigegebenes läuft, alles andere lehnt Grok ab (nicht live geprüft)',
          'Schreiben im Arbeitsordner' + (perms.allowedDirs.length ? ' und in den erlaubten Ordnern' : '') + ' als --allow Edit/Write',
          'Ausführungsrelevante Dateien (.git/, Hooks, .envrc, .grok/ …) als --deny Edit/Write, gilt auch für Pfade in Shell-Befehlen',
          'Muster „ohne Rückfrage“ (nur sichere Präfixe) als --allow Bash(<präfix> *), „abgelehnt“ als --deny',
          perms.network === 'allow' ? 'WebFetch/WebSearch erlaubt' : 'WebFetch/WebSearch gesperrt'
        ],
        notEnforced: [
          'Keine Rückfrage möglich (Ausgabe ist nur lesend): „Immer fragen“ wirkt wie „abgelehnt“',
          'Ein Muster „ohne Rückfrage“ ohne Argumente (z. B. nur „npm test“) greift nur mit Zusatzargumenten – sonst lehnt Grok ab',
          'Lesen geht überall: Grok führt Nur-lese-Werkzeuge und Nur-lese-Shell-Befehle (ls, cat, git log …) in jedem Modus ohne Freigabe aus, auch außerhalb des Projekts',
          `Connectors aus ${PRODUCT_NAME} bindet der Grok-Adapter nicht an (nur die ${PRODUCT_NAME}-Werkzeuge per --plugin-dir, nur lokal); MCP-Server aus der eigenen Grok-Konfiguration bleiben aktiv, ihre Werkzeuge laufen aber nur mit „immer erlauben“ oder einer Freigabe in der eigenen Grok-Konfiguration`,
          ...(perms.network === 'ask' && levelOf(perms) === 'ask' ? ['„Netzwerk: fragen“ wird zu „aus“'] : [])
        ]
      }
  }
}
