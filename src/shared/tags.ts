// Tasks as pills in the input field (e.g. "Design" from "Create something new", a skill, a connector, a plugin).
// Transport to the harness stays text: a short block before the message that every harness reads. The UI
// splits it off again and shows a pill instead of the instruction.

export type MessageTagKind = 'create' | 'skill' | 'connector' | 'plugin'

export interface MessageTag {
  kind: MessageTagKind
  /** create: tile ID (design, slides …); skill/connector: name; plugin: name@marketplace. */
  id: string
  /** Visible name of the pill. */
  label: string
  /** Instruction to the harness (never visible as raw text in the history). */
  instruction: string
}

const KINDS: readonly MessageTagKind[] = ['create', 'skill', 'connector', 'plugin']
// [Auftrag: Design · create:design]\n<instruction>\n[/Auftrag]\n\n
const BLOCK_RE = /^\[Auftrag: ([^\]\n]{1,80}) · (create|skill|connector|plugin):([^\]\n]{1,120})\]\n([\s\S]*?)\n\[\/Auftrag\](?:\n\n|$)/

/** Without characters that break the format; never longer than reading allows (otherwise the block would stay raw text). */
const clean = (s: string, max: number): string => s.replace(/[\]\n]/g, ' ').replace(/ · /g, ' – ').trim().slice(0, max).trim() || '–'

/** Puts the tasks as blocks before the text. Without tasks the text stays unchanged. */
export function joinTags(text: string, tags: MessageTag[]): string {
  if (!tags.length) return text
  const blocks = tags.map((t) => `[Auftrag: ${clean(t.label, 80)} · ${t.kind}:${clean(t.id, 120)}]\n${t.instruction.replace(/\n\[\/Auftrag\]/g, '\n[/ Auftrag]')}\n[/Auftrag]`)
  return `${blocks.join('\n\n')}\n\n${text}`
}

/** Splits off tasks at the beginning. If a block is in the middle of the text, everything stays text. */
export function splitTags(content: string): { text: string; tags: MessageTag[] } {
  const tags: MessageTag[] = []
  let rest = content
  for (let m = BLOCK_RE.exec(rest); m; m = BLOCK_RE.exec(rest)) {
    const kind = m[2] as MessageTagKind
    if (!KINDS.includes(kind)) break
    tags.push({ kind, label: m[1], id: m[3], instruction: m[4] })
    rest = rest.slice(m[0].length)
  }
  return { text: tags.length ? rest : content, tags }
}

/** title: visible name with account ("gmail · Arbeit"); the tag format uses " · " as a separator, so the pill shows a dash. */
export function connectorTag(name: string, title = name): MessageTag {
  const which = title === name ? '' : ` (${title}; not another account of the same service)`
  return { kind: 'connector', id: name, label: title.replace(/ · /g, ' – '), instruction: `Use the tools of the connector "${name}"${which} for this message.` }
}
