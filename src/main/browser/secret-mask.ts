// Setup chats read provider pages that show new keys. The agent gets a placeholder like {{hidden-1}} instead of the key;
// the value stays in the memory of the main process until connector_setup_save puts it into the encrypted storage.
// A heuristic: it recognizes what looks like a key. It is a safeguard, not a guarantee.

const MAX_PER_THREAD = 300
interface Vault {
  next: number
  byId: Map<string, string>
  byValue: Map<string, string>
}
const vaults = new Map<string, Vault>()

const KEY_PREFIX = /^(gh[pousr]_|github_pat_|glpat-|xox[a-z]-|xapp-|sk[-_]|rk_|pk_|whsec_|GOCSPX-|AIza|ya29\.|AKIA|eyJ|lin_|ntn_|secret_|pat[-_]|shp[a-z]{2}_|figd_|hf_|npm_)/
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const HOST = /^([a-z0-9-]+\.)+[a-z]{2,24}(:\d+)?$/

/** Does this word look like a key, token or generated ID? */
export function looksSecret(word: string): boolean {
  if (!/^[\x21-\x7e]+$/.test(word)) return false
  if (KEY_PREFIX.test(word) && word.length >= 16 && /\d/.test(word)) return true
  if (word.length < 20 || HOST.test(word) || /^[^@]+@[^@]+\.[a-z]+$/i.test(word)) return false
  if (UUID.test(word)) return true
  // Names made of words and numbers: "my-project-518607", "docs/getting-started/step-2"
  if (word.split(/[-_./:]/).every((p) => /^([A-Za-z]*|\d+|v\d+)$/.test(p)) && /[-_./:]/.test(word)) return false
  if (/\d/.test(word) && /[A-Za-z]/.test(word)) return true
  return word.length >= 32 && /[a-z]/.test(word) && /[A-Z]/.test(word)
}

function remember(threadId: string, value: string): string {
  let v = vaults.get(threadId)
  if (!v) vaults.set(threadId, (v = { next: 1, byId: new Map(), byValue: new Map() }))
  let id = v.byValue.get(value)
  if (!id) {
    id = `hidden-${v.next++}`
    v.byValue.set(value, id)
    v.byId.set(id, value)
    if (v.byId.size > MAX_PER_THREAD) {
      const [oldId, oldValue] = v.byId.entries().next().value!
      v.byId.delete(oldId)
      v.byValue.delete(oldValue)
    }
  }
  return id
}

/** Replaces key-like words with placeholders and explains them at the end. Addresses keep their IDs, only secret parameters go. */
export function maskSecrets(threadId: string, text: string): { text: string; count: number } {
  const seen = new Map<string, string>()
  let cut = 0
  const masked = text.replace(/[^\s"'`<>()[\]{},;|“”„‘’]+/g, (raw) => {
    if (raw.includes('://')) return raw.replace(/([?&#][\w-]*(?:token|secret|key|code|password)=)[^&#]+/gi, '$1hidden')
    // name=value and name:value: only the value counts
    const lead = /^[A-Za-z][\w-]{1,40}[=:](?=.)/.exec(raw)?.[0] ?? ''
    const tail = /[.:!?]+$/.exec(raw)?.[0] ?? ''
    const word = raw.slice(lead.length, raw.length - tail.length)
    // Shortened by the page extract: unusable, but still not for the agent
    if (word.endsWith('…')) {
      if (!looksSecret(word.slice(0, -1))) return raw
      cut++
      return `${lead}(hidden, cut off)${tail}`
    }
    if (!looksSecret(word)) return raw
    const id = remember(threadId, word)
    seen.set(id, word)
    return `${lead}{{${id}}}${tail}`
  })
  if (!seen.size) return { text: masked, count: cut }
  const legend = [...seen].map(([id, v]) => `- {{${id}}}: ${v.length} characters, starts with ${v.slice(0, 4)}`)
  return { text: `${masked}\n\n## Hidden values (use the placeholder in connector_setup_save)\n${legend.join('\n')}`, count: seen.size + cut }
}

/** Puts the real values back in (also inside a longer value such as "Bearer {{hidden-1}}"). Throws for unknown placeholders. */
export function resolveHidden(threadId: string, value: string): string {
  return value.replace(/\{\{\s*(hidden-\d+)\s*\}\}/g, (_m, id: string) => {
    const v = vaults.get(threadId)?.byId.get(id)
    if (v === undefined) throw new Error(`{{${id}}} is not known (anymore). Read the page again with browser_snapshot and use the new placeholder.`)
    return v
  })
}

export function clearHidden(threadId: string): void {
  vaults.delete(threadId)
}
