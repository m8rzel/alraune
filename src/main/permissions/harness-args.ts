// Projekt-Rechte auf die Optionen der einzelnen CLIs abbilden – rein funktional (testbar).
// Claude Code und OpenCode fragen je Aufruf beim Leitstand nach (volle Durchsetzung: Shell und Schreibzugriffe
// gehen alle über die Rechte-Abfrage, die CLIs bekommen keine Pauschalfreigabe für Befehle).
// Codex und Gemini CLI können im Hintergrundbetrieb nicht nachfragen → nur Sandbox/Listen, ehrlich benannt.
import type { HarnessEnforcement, ProjectPermissions } from '@shared/api/phase2'
import type { HarnessId } from '@shared/types'
import { isBlanketProgram, isNetworkCommand, isSimpleCommand, lexWords, normCmd, resolveProgram } from './rules'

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
}

/**
 * Claude Code: --allowedTools Bash(muster:*) (nur sichere Präfixe; mit Leitstand-MCP lässt buildClaudeArgs sie weg,
 * dann geht jeder Befehl über permission_request), --disallowedTools für Abgelehntes, --add-dir für erlaubte Ordner.
 */
export function claudePermissionArgs(perms: ProjectPermissions): ClaudePermissionArgs {
  // Exakt (ohne „:*“): Claude lässt dann keine Zusatzargumente zu. Mit Leitstand-MCP lässt buildClaudeArgs Bash(…) ganz weg.
  const allowedTools = cliAutoAllowPrefixes(perms).map((p) => `Bash(${p})`)
  for (const t of perms.allowTools) {
    if (!SAFE.test(t)) continue
    if (perms.network === 'deny' && /^web/i.test(t)) continue
    allowedTools.push(t)
  }
  if (perms.network === 'allow') allowedTools.push('WebFetch', 'WebSearch')
  const disallowedTools = perms.deny
    .map((p) => prefixOf(p))
    .filter((p): p is string => !!p)
    .map((p) => `Bash(${p}:*)`)
  if (perms.network === 'deny') disallowedTools.push('WebFetch', 'WebSearch')
  return { allowedTools: [...new Set(allowedTools)], disallowedTools: [...new Set(disallowedTools)], addDirs: [...new Set(perms.allowedDirs)] }
}

const tomlStr = (s: string) => JSON.stringify(s)

/** Codex (approval_policy=never): Sandbox-Schreibordner und Netzwerk an/aus. Befehlsmuster kann Codex hier nicht prüfen. */
export function codexPermissionArgs(perms: ProjectPermissions): string[] {
  const args: string[] = []
  if (perms.allowedDirs.length) args.push('-c', `sandbox_workspace_write.writable_roots=[${perms.allowedDirs.map(tomlStr).join(',')}]`)
  args.push('-c', `sandbox_workspace_write.network_access=${perms.network === 'allow'}`)
  return args
}

/** Gemini CLI: --include-directories und --allowed-tools run_shell_command(muster). */
export function geminiPermissionArgs(perms: ProjectPermissions): string[] {
  const args: string[] = []
  if (perms.allowedDirs.length) args.push('--include-directories', perms.allowedDirs.join(','))
  // Keine Shell-Freigaben: Gemini vergleicht run_shell_command(…) als Präfix und ließe beliebige Zusatzargumente zu
  // (git branch --del …). Ohne Rückfrage-Weg lehnt Gemini Shell-Befehle im Hintergrundbetrieb dann ab.
  const tools: string[] = []
  if (perms.network === 'allow') tools.push('web_fetch', 'google_web_search')
  if (tools.length) args.push('--allowed-tools', ...tools)
  return args
}

/**
 * OpenCode: alles Fragwürdige auf „ask“ stellen; die Rückfrage kommt beim Leitstand an (permission.asked) und
 * wird dort gegen die Projekt-Rechte geprüft. Abgelehnte Muster zusätzlich direkt in OpenCode sperren.
 */
export function opencodePermissionConfig(perms: ProjectPermissions): Record<string, unknown> {
  const bash: Record<string, string> = { '*': 'ask' }
  for (const p of perms.deny) {
    const pre = prefixOf(p)
    if (pre) bash[`${pre}*`] = 'deny'
  }
  const web = perms.network === 'deny' ? 'deny' : 'ask'
  // Schreibzugriffe ebenfalls über die Rückfrage: der Leitstand erlaubt im Arbeitsordner ohne Karte und fragt bei
  // ausführungsrelevanten Dateien (.git/, Hooks, .envrc …) und bei package.json-Skripten.
  return { bash, edit: 'ask', read: 'allow', external_directory: 'ask', webfetch: web, websearch: web }
}

/** „Ohne Rückfrage“-Muster, die Projektcode starten (npm test, make …): der Inhalt (package.json, Makefile, Tests) ist frei änderbar. */
export function projectCodeRunners(perms: ProjectPermissions): string[] {
  const re = /^((npm|pnpm|yarn|bun)( (test|start|run|run-script|t)\b|$)|(make|just|task|rake|gradle|gradlew|mvn)\b|(cargo|go|swift|dotnet) (test|run|build)\b|(pytest|vitest|jest|mocha|tox)\b)/
  return perms.autoAllow.filter((p) => re.test(normCmd(p)))
}

/** Was je Harness durchgesetzt wird – für die Oberfläche (Abschnitt „Rechte“). */
export function enforcementFor(harness: HarnessId, perms: ProjectPermissions): HarnessEnforcement {
  const e = enforcementBase(harness, perms)
  const runners = projectCodeRunners(perms)
  if (runners.length)
    e.notEnforced.push(
      `${runners.map((r) => `„${r}“`).join(', ')} läuft ohne Rückfrage und führt dabei beliebigen Projektcode aus (Skripte in package.json, Tests, Makefile) – Änderungen an diesen Dateien im Arbeitsordner werden nicht eigens gefragt (außer Skript-Änderungen in package.json bei Claude Code/OpenCode)`
    )
  return e
}

function enforcementBase(harness: HarnessId, perms: ProjectPermissions): HarnessEnforcement {
  const hasCmdRules = perms.autoAllow.length + perms.alwaysAsk.length + perms.deny.length > 0
  switch (harness) {
    case 'claude-code':
      return {
        harness,
        level: 'full',
        enforced: [
          'Jeder Shell-Befehl und jeder Schreibzugriff geht über die Rückfrage beim Leitstand (Muster „ohne Rückfrage“ ohne Karte)',
          'Abgelehnte Muster zusätzlich als --disallowedTools',
          'Erlaubte Ordner als --add-dir, andere Ordner mit Rückfrage',
          'Ausführungsrelevante Dateien (.git/, Hooks, .envrc …) immer mit Rückfrage',
          'Netzwerk-Regel für WebFetch/WebSearch und Shell'
        ],
        notEnforced: []
      }
    case 'opencode':
      return {
        harness,
        level: 'full',
        enforced: [
          'Rückfrage je Shell-Befehl, Schreibzugriff, Netzwerk und Ordner außerhalb über den Leitstand (permission.asked)',
          'Abgelehnte Muster direkt in der OpenCode-Konfiguration gesperrt',
          'Ausführungsrelevante Dateien (.git/, Hooks, .envrc …) immer mit Rückfrage'
        ],
        notEnforced: []
      }
    case 'codex':
      return {
        harness,
        level: 'partial',
        enforced: [
          'Sandbox „workspace-write“: Schreiben nur im Arbeitsordner' + (perms.allowedDirs.length ? ' und in den erlaubten Ordnern' : ''),
          perms.network === 'allow' ? 'Netzwerk in der Sandbox an' : 'Netzwerk in der Sandbox aus'
        ],
        notEnforced: [
          'Keine Rückfrage möglich (Codex läuft ohne Freigabe-Dialog): Befehle laufen in der Sandbox ohne Karte',
          ...(hasCmdRules ? ['Befehlsmuster („ohne Rückfrage“, „immer fragen“, „abgelehnt“) prüft Codex nicht'] : []),
          'Schreiben in ausführungsrelevante Dateien (.envrc, .npmrc, Hooks …) wird nicht eigens gefragt',
          ...(perms.network === 'ask' ? ['„Netzwerk: fragen“ wird zu „aus“'] : [])
        ]
      }
    case 'gemini':
      return {
        harness,
        level: 'partial',
        enforced: [
          'Keine Shell-Freigabe an Gemini: Präfix-Freigaben ließen beliebige Zusatzargumente zu',
          'Erlaubte Ordner als --include-directories',
          'Dateiänderungen automatisch (auto_edit)'
        ],
        notEnforced: [
          'Keine Rückfrage möglich: Shell-Befehle (auch Muster „ohne Rückfrage“) lehnt Gemini im Hintergrundbetrieb ab, statt zu fragen (nicht live geprüft)',
          '„Immer fragen“ wirkt dadurch wie „abgelehnt“',
          'Dateiänderungen laufen automatisch (auto_edit), auch an ausführungsrelevanten Dateien (.git/, Hooks, .envrc …)'
        ]
      }
  }
}
