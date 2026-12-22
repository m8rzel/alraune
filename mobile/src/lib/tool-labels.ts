// Kopie von src/shared/tool-labels.ts (Metro löst Pfade außerhalb von mobile/ nicht auf). Nur dort ändern und hierher
// übernehmen – tests/mobile-tool-labels.test.ts hält beide gleich.
// Lesbare Namen für Werkzeugaufrufe im Verlauf („Dateien auflisten“ statt „$ ls -la …“). Details erst beim Aufklappen.
import { t } from '@/i18n'
import { PRODUCT_NAME } from './brand'

const SHELL: [RegExp, string][] = [
  [/^(ls|tree|eza|exa)\b/, 'List files'],
  [/^(cat|head|tail|less|bat|sed -n|nl)\b/, 'Read file'],
  [/^(grep|rg|ag|ack)\b/, 'Search code'],
  [/^(find|fd|mdfind|locate)\b/, 'Find files'],
  [/^(which|type|command -v|whereis)\b/, 'Check programs'],
  [/^git (status|diff|log|show|branch|rev-parse|blame)\b/, 'View Git status'],
  [/^git (add|commit)\b/, 'Commit changes'],
  [/^git (checkout|switch|merge|rebase|stash|reset|restore)\b/, 'Change Git working state'],
  [/^git (push|pull|fetch|clone)\b/, 'Sync with remote'],
  [/^(npm|pnpm|yarn|bun) (install|i|ci|add)\b/, 'Install dependencies'],
  [/^(npm|pnpm|yarn|bun) (run )?(test|vitest)\b|^(npx )?(vitest|jest|pytest|go test|cargo test)\b/, 'Run tests'],
  [/^(npm|pnpm|yarn|bun) (run )?(build|typecheck|lint)\b|^(npx )?(tsc|eslint|vite build)\b|^(cargo|go) build\b|^make\b/, 'Build and check'],
  [/^(npm|pnpm|yarn|bun) (run )?(dev|start)\b/, 'Start server'],
  [/^(mkdir|touch)\b/, 'Create folder or file'],
  [/^(cp|mv|rsync)\b/, 'Copy or move files'],
  [/^(rm|trash|rmdir)\b/, 'Delete files'],
  [/^(curl|wget|http)\b/, 'Web request'],
  [/^(python3?|node|ruby|deno|bun|tsx|ts-node)\b/, 'Run script'],
  [/^(pdftotext|pdfinfo|mdls|file|stat|wc|du|df)\b/, 'Inspect files'],
  [/^(open|osascript)\b/, 'Open app'],
  [/^(cd|pwd|echo|printf|date|env)\b/, 'Check environment']
]

/** Lesbarer Name eines Shell-Befehls; erster erkannter Teil einer Kette zählt. */
export function describeShell(command: string): string {
  const parts = command
    .replace(/\\\n/g, ' ')
    .split(/&&|\|\||;|\n|\|/)
    .map((p) => p.trim().replace(/^(sudo|env [A-Z_]+=\S+|[A-Z_]+=\S+)\s+/, '').replace(/^cd \S+\s*$/, ''))
    .filter(Boolean)
  for (const p of parts) for (const [re, label] of SHELL) if (re.test(p) && label !== 'Check environment') return t(label)
  for (const p of parts) for (const [re, label] of SHELL) if (re.test(p)) return t(label)
  return t('Run command')
}

const NAMED: Record<string, string> = {
  read: 'Read file', read_file: 'Read file', read_many_files: 'Read files', view: 'Read file',
  write: 'Write file', write_file: 'Write file', create: 'Write file',
  edit: 'Edit file', multiedit: 'Edit file', replace: 'Edit file', edit_file: 'Edit file', apply_patch: 'Edit file', notebookedit: 'Edit notebook',
  grep: 'Search code', search_file_content: 'Search code', glob: 'Find files', list: 'List files', ls: 'List files', list_directory: 'List files',
  webfetch: 'Read web page', web_fetch: 'Read web page', websearch: 'Search the web', web_search: 'Search the web', google_web_search: 'Search the web',
  task: 'Subtask', agent: 'Subtask', todowrite: 'Checklist', write_todos: 'Checklist'
}

/** Eigene Werkzeuge der App (MCP-Server „leitstand“): deutsche Namen statt Kennungen */
const OWN: Record<string, string> = {
  artifact_publish: 'Create artifact', artifact_update: 'Edit artifact', artifact_read: 'Read artifact', artifact_list: 'List artifacts',
  artifact_export: 'Export artifact', artifact_declare: 'Declare live data', result_attach: 'Show result files', checklist_set: 'Checklist', decision_request: 'Question',
  design_create: 'Create design', design_update: 'Edit design', design_read: 'Read design', design_add_board: 'Add board',
  design_set_board: 'Edit board', design_comments: 'Read comments', design_reply_comment: 'Reply to comment',
  design_resolve_comment: 'Resolve comment', whiteboard_create: 'Create whiteboard', whiteboard_edit: 'Edit whiteboard',
  whiteboard_read: 'Read whiteboard', memory_read: 'Read memory', memory_write: 'Save memory', message_react: 'React', message_unreact: 'Remove reaction',
  thread_start: 'Start thread', thread_message: 'Write to thread', thread_list: 'List threads', thread_stop: 'Pause thread', thread_resume: 'Resume thread', thread_rename: 'Rename thread', thread_merge: 'Apply changes', thread_discard: 'Discard changes', message_coordinator: 'Write to coordinator', handoff_start: 'Device handoff', schedule_create: 'Schedule task', schedule_list: 'View scheduled tasks', schedule_delete: 'Delete scheduled task',
  routing_resolve: 'Choose routing', routing_suggest: 'Suggest routing', routing_rule_save: 'Save routing rule',
  routing_feedback: 'Routing feedback', permission_request: 'Request approval', browser_open: 'Open web page',
  browser_click: 'Click in browser', browser_type: 'Type in browser', browser_snapshot: 'Read web page', browser_screenshot: 'Screenshot',
  browser_back: 'Go back in browser', browser_close: 'Close browser', app_list: 'List apps', app_focus: 'Bring app to front',
  app_click: 'Click in app', app_type: 'Type in app', app_ui_tree: 'Read app UI', app_control_status: 'Check app control',
  sim_devices: 'List simulators', sim_open: 'Open simulator', sim_run: 'Start app in simulator', sim_snapshot: 'Read simulator screen', sim_tap: 'Tap in simulator', sim_swipe: 'Swipe in simulator', sim_type: 'Type in simulator', sim_button: 'Press simulator button', sim_screenshot: 'Simulator screenshot', sim_logs: 'Read simulator log', sim_open_url: 'Open address in simulator', sim_close: 'Close simulator'
}

/**
 * Eigenes Werkzeug der App? Liefert den Kurznamen. Der MCP-Server heißt intern weiter „leitstand“; je Harness steht er
 * anders davor (mcp__leitstand__x, mcp_leitstand_x, leitstand__x, leitstand_x, leitstand.x) – sichtbar sein soll er nie.
 */
export function ownTool(name: string): string | null {
  return /^(?:mcp_{1,2})?leitstand(?:_{1,2}|[./])([a-z][a-z0-9_]*)$/i.exec(name)?.[1].toLowerCase() ?? null
}

/** Zeile über Bildern aus Werkzeugen; ältere Nachrichten nennen noch den internen Servernamen („Bild aus leitstand: browser_screenshot“) */
export function toolImageNote(content: string): string {
  const own = /(?:^|\s)leitstand: ([a-z][a-z0-9_]*)$/i.exec(content)
  return own ? toolLabel(`mcp__leitstand__${own[1]}`) : content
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
  if (NAMED[n]) return t(NAMED[n])
  const own = ownTool(name)
  if (own) return OWN[own] ? t(OWN[own]) : `${PRODUCT_NAME}: ${own.replace(/_/g, ' ')}`
  if (n.startsWith('mcp__')) {
    const [server, tool] = name.slice(5).split('__')
    return `${server}: ${(tool ?? '').replace(/_/g, ' ')}`
  }
  return name
}
