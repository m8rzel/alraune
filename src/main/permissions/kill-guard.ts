// The lock against ending processes by name, pattern or en masse in runs of all harnesses, at every permission level.
// What counts is in mass-kill.ts; here is how it takes effect before a command runs (measured with the real CLIs, December 2026):
//   Claude Code 2.1.358  PreToolUse hook via --settings (also in bypassPermissions) plus --disallowedTools
//   Codex 0.178.0        PreToolUse hook via -c, marked as trusted for exactly this command (otherwise Codex skips it silently)
//   Grok 1.0.100         PreToolUse hook in the plugin folder (local) plus --deny
//   OpenCode 1.19.6      plugin hook tool.execute.before
//   Gemini 0.74.1        --policy file (it ignores hooks from our settings file); only recognizes the direct forms
//   all, local           substitutes for pkill/killall in front of the PATH, for programs that call them themselves; only a second
//                        layer: login shells (zsh -lc) on macOS put /usr/bin first again
// The hook asks Alraune's local server (POST with the hook's JSON); if that is unreachable, a simple text check applies.
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PRODUCT_NAME } from '@shared/brand'
import type { HarnessRunInput } from '../harness/types'
import { askForPlace, WAIT } from '../load/heavy-commands'
import { massKillKind, type MassKillKind } from './mass-kill'

export const GUARD_URL_ENV = 'ALRAUNE_KILL_GUARD_URL'

const WHAT: Record<MassKillKind, string> = {
  name: 'ends processes by name or pattern',
  group: 'ends whole process groups or everything (kill with -1, 0 or a negative number)',
  search: 'ends processes found by a search'
}

const RIGHT_WAY =
  'It would also hit the user\'s programs and other threads. Instead remember the process ID when you start something (cmd & echo $!) and end exactly that one: kill <pid>. If you do not know the process ID, leave the process running and tell the user.'

/** Message for the agent */
export const massKillMessage = (kind: MassKillKind): string => `Blocked by ${PRODUCT_NAME}: this command ${WHAT[kind]}. ${RIGHT_WAY} This lock applies at every permission level; do not work around it.`

/** Rule for the thread instructions */
export const KILL_RULE = `- Ending processes: only ones you started yourself, by their process ID (cmd & echo $!, later kill <pid>) or through their handle.
  pkill, killall, kill with -1, 0 or a negative number, and pgrep/ps/lsof piped into kill are blocked: they hit the user's programs and
  other threads. Test windows, servers and browsers you open you also close yourself, including after errors and timeouts.`

/** Tools that run shell commands (names of all harnesses) */
const SHELL_TOOL = /^(bash|shell|monitor|powershell|exec|exec_command|shell_command|local_shell|run_shell_command|run_terminal_cmd|run_terminal_command)$/i

const fieldsOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>

/** The shell command of a tool call; empty for other tools. */
function shellCommand(toolName: string, input: unknown): string {
  if (toolName && !SHELL_TOOL.test(toolName)) return ''
  const i = fieldsOf(input)
  const raw = i.command ?? i.cmd ?? i.script
  // Array form ["bash","-lc","…"]: quote again so that the words stay separate
  return Array.isArray(raw) ? raw.map((w) => `'${String(w).replace(/'/g, `'\\''`)}'`).join(' ') : typeof raw === 'string' ? raw : ''
}

/** Check for a tool call; null = no objection. remote: files of the command are not on this computer. */
export function guardToolCall(toolName: string, input: unknown, cwd: string | null, remote = false): string | null {
  const command = shellCommand(toolName, input)
  if (!command) return null
  const i = fieldsOf(input)
  const dir = [i.workdir, i.cwd, i.dir_path].find((d): d is string => typeof d === 'string' && d.startsWith('/')) ?? cwd
  const kind = massKillKind(command, remote ? null : dir, !remote)
  return kind ? massKillMessage(kind) : null
}

/** Answer to a hook (JSON of Claude Code, Codex, Grok or of the OpenCode plugin): empty text = allowed */
export function answerGuardHook(body: unknown, remote: boolean): string {
  const b = fieldsOf(body)
  const cwd = b.cwd ?? b.workspaceRoot
  return guardToolCall(String(b.tool_name ?? b.toolName ?? ''), b.tool_input ?? b.toolInput, typeof cwd === 'string' ? cwd : null, remote) ?? ''
}

/** Same hook, allowed command: does a build have to wait because the computer is busy (load/heavy-commands.ts)? */
export function askForPlaceHook(body: unknown, threadId: string): Promise<string> {
  const b = fieldsOf(body)
  const input = b.tool_input ?? b.toolInput
  const id = b.tool_use_id ?? b.toolUseId
  return askForPlace({
    threadId,
    command: shellCommand(String(b.tool_name ?? b.toolName ?? ''), input),
    toolId: typeof id === 'string' && id ? id : undefined,
    background: fieldsOf(input).run_in_background === true
  })
}

// ---------- Address of the check ----------
// The path is a random secret of its own: whoever reads it from the environment can only have commands checked.
const guardPath = `/kill-guard/${randomBytes(18).toString('base64url')}`
let base: string | null = null

export const isGuardPath = (pathname: string): boolean => pathname === guardPath
export function setKillGuardBase(url: string | null): void {
  base = url
}

/** Environment for a run. Remote only together with the MCP address: its tunnel then also carries this one. */
export function killGuardEnv(input: Pick<HarnessRunInput, 'location' | 'mcp' | 'threadId'>): Record<string, string> {
  const local = input.location.kind === 'local'
  if (!base || (!local && !input.mcp?.url)) return {}
  return { [GUARD_URL_ENV]: `${base}${guardPath}${local ? `?thread=${encodeURIComponent(input.threadId)}` : '?remote=1'}` }
}

// ---------- Hook for Claude Code, Codex and Grok ----------
const FALLBACK = `Blocked by ${PRODUCT_NAME}: do not end processes by name. Remember the process ID when you start something (cmd & echo $!) and use kill <pid>.`

// Without files and without ' inside, so that it also works via SSH and Docker. Exit 2 with text on stderr = rejected.
const HOOK_SCRIPT = [
  'i=$(cat)',
  `if [ -n "$${GUARD_URL_ENV}" ]; then while r=$(printf %s "$i" | curl -sf --noproxy "*" -m 8 -H "Content-Type: application/json" --data-binary @- "$${GUARD_URL_ENV}" 2>/dev/null); do [ "$r" = "${WAIT}" ] && { sleep 2; continue; }; [ -z "$r" ] && exit 0; printf "%s\\n" "$r" >&2; exit 2; done; fi`,
  // Not reachable: the word in command position in the JSON text
  `if printf %s "$i" | grep -Eq "(\\"(command|cmd)\\" *: *\\"|[;&|(] *|[\\\\]n *)((sudo|exec|nohup|command) +)*([^ \\";|&]*/)?(pkill|killall) "; then echo "${FALLBACK.replace(/[$"`\\]/g, '\\$&')}" >&2; exit 2; fi`,
  'exit 0'
].join('; ')
export const KILL_GUARD_HOOK = `/bin/sh -c '${HOOK_SCRIPT}'`
/** Above the longest wait for a place (load/heavy-commands.ts); a single question takes at most 8 s. */
const TIMEOUT_S = 600

/** Content for `claude --settings` */
export const claudeKillGuardHooks = (): Record<string, unknown> => ({ PreToolUse: [{ matcher: 'Bash|Monitor|PowerShell', hooks: [{ type: 'command', command: KILL_GUARD_HOOK, timeout: TIMEOUT_S }] }] })
/** Second layer in case the user has switched off all hooks */
export const CLAUDE_KILL_DENY = ['Bash(pkill:*)', 'Bash(killall:*)']

/** hooks/hooks.json in the Grok plugin folder */
export const grokKillGuardHooks = (): Record<string, unknown> => ({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: KILL_GUARD_HOOK, timeout: TIMEOUT_S, onFailure: 'block' }] }] } })
export const GROK_KILL_DENY = ['--deny', 'Bash(pkill*)', '--deny', 'Bash(killall*)']

/**
 * Codex: the hook and its trust entry. The hash is the one Codex computes itself (SHA-256 over compact JSON with sorted keys);
 * it applies only to this command, hooks of the user stay as they are. Deliberately not --dangerously-bypass-hook-trust.
 */
export function codexKillGuardArgs(): string[] {
  const s = JSON.stringify
  const hash = createHash('sha256')
    .update(s({ event_name: 'pre_tool_use', hooks: [{ async: false, command: KILL_GUARD_HOOK, timeout: TIMEOUT_S, type: 'command' }], matcher: '' }))
    .digest('hex')
  return [
    '-c',
    `hooks.PreToolUse=[{matcher="",hooks=[{type="command",command=${s(KILL_GUARD_HOOK)},timeout=${TIMEOUT_S}}]}]`,
    '-c',
    `hooks.state={"/<session-flags>/config.toml:pre_tool_use:0:0"={trusted_hash="sha256:${hash}"}}`
  ]
}

/** OpenCode plugin; the message reaches the model as a tool error. */
export const OPENCODE_KILL_GUARD_PLUGIN = `// ${PRODUCT_NAME}: no ending of processes by name, pattern or en masse
export const AlrauneKillGuard = async ({ directory }) => {
  const url = process.env.${GUARD_URL_ENV}
  return {
    'tool.execute.before': async (input, output) => {
      if (input.tool !== 'bash') return
      let reason = null
      const ask = async () => {
        const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool_name: 'bash', tool_input: output.args, tool_use_id: input.callID, cwd: directory }), signal: AbortSignal.timeout(8000) })
        return res.ok ? res.text() : null
      }
      try {
        while ((reason = await ask()) === '${WAIT}') await new Promise((r) => setTimeout(r, 2000))
      } catch {
        reason = null
      }
      if (reason === null) reason = /(^|[;&|(\\n])\\s*((sudo|exec|nohup|command)\\s+)*([^\\s;|&]*\\/)?(pkill|killall)\\s/.test(String(output.args?.command ?? '')) ? ${JSON.stringify(FALLBACK)} : ''
      if (reason) throw new Error(reason)
    }
  }
}
`

/**
 * Gemini policy (RE2 against `\\0"command":"<JSON>`, each part of a chain individually; no nested quantifiers, see
 * geminiReadonlyAllowRegex). Only the direct forms; the substitutes in the PATH catch the rest.
 */
export function geminiKillGuardRegex(): string {
  const start = `(sudo |env |nohup |exec |command |)((ba|z|)sh -l?c ['"\\\\]*|)([^ "\\x00]*/|)`
  return `${start}((pkill|killall)[ "]|kill (-- |-[A-Za-z0-9]+ |-[A-Za-z0-9]+ -- )(-[0-9$]|0[ "])|kill 0[ "])`
}
export const geminiKillGuardPolicy = (): string =>
  ['[[rule]]', 'toolName = "run_shell_command"', `commandRegex = ${JSON.stringify(geminiKillGuardRegex())}`, 'decision = "deny"', 'priority = 999', `denyMessage = ${JSON.stringify(massKillMessage('name'))}`, ''].join('\n')

// ---------- Substitutes in the PATH ----------
let shimDir: string | null = null

/** Creates the substitutes for pkill/killall (app start). Not for the user's terminal, only for runs. */
export function installKillShims(dataDir: string): string | null {
  if (process.platform === 'win32') return null
  const dir = join(dataDir, 'run-bin')
  try {
    mkdirSync(dir, { recursive: true })
    for (const n of ['pkill', 'killall']) {
      writeFileSync(join(dir, n), `#!/bin/sh\necho '${massKillMessage('name').replace(/'/g, `'\\''`)}' >&2\nexit 126\n`)
      chmodSync(join(dir, n), 0o755)
    }
    shimDir = dir
  } catch (err) {
    console.error('[guard] Substitutes for pkill/killall not created:', (err as Error).message)
  }
  return shimDir
}

/** PATH for a local run with the substitutes in front */
export const withKillShims = (path: string): string => (shimDir ? `${shimDir}:${path}` : path)
