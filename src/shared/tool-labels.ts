// Lesbare Namen für Werkzeugaufrufe im Verlauf („Dateien auflisten“ statt „$ ls -la …“). Details erst beim Aufklappen.
import { PRODUCT_NAME } from './brand'

const SHELL: [RegExp, string][] = [
  [/^(ls|tree|eza|exa)\b/, 'Dateien auflisten'],
  [/^(cat|head|tail|less|bat|sed -n|nl)\b/, 'Datei lesen'],
  [/^(grep|rg|ag|ack)\b/, 'Im Code suchen'],
  [/^(find|fd|mdfind|locate)\b/, 'Dateien suchen'],
  [/^(which|type|command -v|whereis)\b/, 'Programme prüfen'],
  [/^git (status|diff|log|show|branch|rev-parse|blame)\b/, 'Git-Stand ansehen'],
  [/^git (add|commit)\b/, 'Änderungen sichern'],
  [/^git (checkout|switch|merge|rebase|stash|reset|restore)\b/, 'Git-Arbeitsstand ändern'],
  [/^git (push|pull|fetch|clone)\b/, 'Mit dem Remote abgleichen'],
  [/^(npm|pnpm|yarn|bun) (install|i|ci|add)\b/, 'Abhängigkeiten installieren'],
  [/^(npm|pnpm|yarn|bun) (run )?(test|vitest)\b|^(npx )?(vitest|jest|pytest|go test|cargo test)\b/, 'Tests ausführen'],
  [/^(npm|pnpm|yarn|bun) (run )?(build|typecheck|lint)\b|^(npx )?(tsc|eslint|vite build)\b|^(cargo|go) build\b|^make\b/, 'Bauen und prüfen'],
  [/^(npm|pnpm|yarn|bun) (run )?(dev|start)\b/, 'Server starten'],
  [/^(mkdir|touch)\b/, 'Ordner oder Datei anlegen'],
  [/^(cp|mv|rsync)\b/, 'Dateien kopieren oder verschieben'],
  [/^(rm|trash|rmdir)\b/, 'Dateien löschen'],
  [/^(curl|wget|http)\b/, 'Webabruf'],
  [/^(python3?|node|ruby|deno|bun|tsx|ts-node)\b/, 'Skript ausführen'],
  [/^(pdftotext|pdfinfo|mdls|file|stat|wc|du|df)\b/, 'Dateien untersuchen'],
  [/^(open|osascript)\b/, 'Programm öffnen'],
  [/^(cd|pwd|echo|printf|date|env)\b/, 'Umgebung prüfen']
]

/** Lesbarer Name eines Shell-Befehls; erster erkannter Teil einer Kette zählt. */
export function describeShell(command: string): string {
  const parts = command
    .replace(/\\\n/g, ' ')
    .split(/&&|\|\||;|\n|\|/)
    .map((p) => p.trim().replace(/^(sudo|env [A-Z_]+=\S+|[A-Z_]+=\S+)\s+/, '').replace(/^cd \S+\s*$/, ''))
    .filter(Boolean)
  for (const p of parts) for (const [re, label] of SHELL) if (re.test(p) && label !== 'Umgebung prüfen') return label
  for (const p of parts) for (const [re, label] of SHELL) if (re.test(p)) return label
  return 'Befehl ausführen'
}

const NAMED: Record<string, string> = {
  read: 'Datei lesen', read_file: 'Datei lesen', read_many_files: 'Dateien lesen', view: 'Datei lesen',
  write: 'Datei schreiben', write_file: 'Datei schreiben', create: 'Datei schreiben',
  edit: 'Datei ändern', multiedit: 'Datei ändern', replace: 'Datei ändern', edit_file: 'Datei ändern', apply_patch: 'Datei ändern', notebookedit: 'Notebook ändern',
  grep: 'Im Code suchen', search_file_content: 'Im Code suchen', glob: 'Dateien suchen', list: 'Dateien auflisten', ls: 'Dateien auflisten', list_directory: 'Dateien auflisten',
  webfetch: 'Webseite lesen', web_fetch: 'Webseite lesen', websearch: 'Im Web suchen', web_search: 'Im Web suchen', google_web_search: 'Im Web suchen',
  task: 'Teilaufgabe', agent: 'Teilaufgabe', todowrite: 'Checkliste', write_todos: 'Checkliste'
}

/** Lesbarer Name eines Werkzeugaufrufs aus Name und Eingabe (Eingabe als JSON-Text oder Objekt). */
export function toolLabel(name: string, input?: unknown): string {
  let i: Record<string, unknown> = {}
  try {
    i = typeof input === 'string' ? (JSON.parse(input) as Record<string, unknown>) : ((input as Record<string, unknown>) ?? {})
  } catch {
    /* gekürzte Eingabe */
  }
  const n = name.toLowerCase()
  if (n === 'bash' || n === 'shell' || n === 'run_shell_command' || n === 'exec_command' || n === 'command_execution' || n === 'local_shell') {
    const cmd = i.command ?? i.cmd
    return describeShell(Array.isArray(cmd) ? cmd.join(' ') : String(cmd ?? ''))
  }
  if (NAMED[n]) return NAMED[n]
  if (n.startsWith('mcp__leitstand__')) return `${PRODUCT_NAME}: ${n.slice(16).replace(/_/g, ' ')}`
  if (n.startsWith('mcp__')) {
    const [server, tool] = name.slice(5).split('__')
    return `${server}: ${(tool ?? '').replace(/_/g, ' ')}`
  }
  return name
}
