// Half-written messages per chat (key: Mac + project or thread). Survive leaving the chat, an app restart
// and a crash. Kept in memory and saved shortly after each change.
import { readJsonSync, writeJsonSync } from './localFiles'

const FILE = 'drafts.json'
const MAX = 50
let cache: Record<string, { text: string; at: string }> | null = null
let timer: ReturnType<typeof setTimeout> | null = null

function all() {
  if (!cache) cache = readJsonSync<Record<string, { text: string; at: string }>>(FILE) ?? {}
  return cache
}

function flush() {
  timer = null
  const list = Object.entries(all())
    .sort((a, b) => b[1].at.localeCompare(a[1].at))
    .slice(0, MAX)
  cache = Object.fromEntries(list)
  writeJsonSync(FILE, cache)
}

/** Write pending changes now (before the app ends). */
export function flushDrafts(): void {
  if (!timer) return
  clearTimeout(timer)
  flush()
}

export const readDraft = (key: string): string => all()[key]?.text ?? ''

export function saveDraft(key: string, text: string, now = false): void {
  const d = all()
  if (text.trim()) d[key] = { text, at: new Date().toISOString() }
  else delete d[key]
  if (timer) clearTimeout(timer)
  if (now) flush()
  else timer = setTimeout(flush, 400)
}
