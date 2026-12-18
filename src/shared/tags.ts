// Aufträge als Pillen im Eingabefeld (z. B. „Design“ aus „Etwas Neues erstellen“, ein Skill, ein Connector, ein Plugin).
// Transport an die Harness bleibt Text: ein kurzer Block vor der Nachricht, den jede Harness liest. Die Oberfläche
// trennt ihn wieder ab und zeigt eine Pille statt der Anweisung.

export type MessageTagKind = 'create' | 'skill' | 'connector' | 'plugin'

export interface MessageTag {
  kind: MessageTagKind
  /** create: Kachel-ID (design, slides …); skill/connector: Name; plugin: name@marktplatz. */
  id: string
  /** Sichtbarer Name der Pille. */
  label: string
  /** Anweisung an die Harness (nie als Rohtext im Verlauf sichtbar). */
  instruction: string
}

const KINDS: readonly MessageTagKind[] = ['create', 'skill', 'connector', 'plugin']
// [Auftrag: Design · create:design]\n<Anweisung>\n[/Auftrag]\n\n
const BLOCK_RE = /^\[Auftrag: ([^\]\n]{1,80}) · (create|skill|connector|plugin):([^\]\n]{1,120})\]\n([\s\S]*?)\n\[\/Auftrag\](?:\n\n|$)/

/** Ohne Zeichen, die das Format brechen; nie länger als das Lesen erlaubt (sonst bliebe der Block Rohtext). */
const clean = (s: string, max: number): string => s.replace(/[\]\n]/g, ' ').replace(/ · /g, ' – ').trim().slice(0, max).trim() || '–'

/** Setzt die Aufträge als Blöcke vor den Text. Ohne Aufträge bleibt der Text unverändert. */
export function joinTags(text: string, tags: MessageTag[]): string {
  if (!tags.length) return text
  const blocks = tags.map((t) => `[Auftrag: ${clean(t.label, 80)} · ${t.kind}:${clean(t.id, 120)}]\n${t.instruction.replace(/\n\[\/Auftrag\]/g, '\n[/ Auftrag]')}\n[/Auftrag]`)
  return `${blocks.join('\n\n')}\n\n${text}`
}

/** Trennt Aufträge am Anfang ab. Steht ein Block mitten im Text, bleibt alles Text. */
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
