// "Paste a link or configuration": what the main process recognized and how the user's entries turn it into the final
// command. Shared, so that the preview in the dialog and the command that is stored come from the same function.

/** Text with holes the user fills; `field` = ID of a PasteField. */
export type PasteArgPart = { text: string } | { field: string }
export interface PasteArg {
  parts: PasteArgPart[]
  /** The option in front (e.g. "-v") is left out together with this argument if its field stays empty. */
  withPrevious?: boolean
}

export interface PasteField {
  /** env:NAME, header:NAME or arg:0 */
  id: string
  name: string
  target: 'env' | 'header' | 'arg'
  kind: 'secret' | 'text' | 'folder' | 'file'
  required: boolean
  default: string
  /** The pasted text contained a value that looks like a secret: it stays in the main process. */
  hasValue: boolean
  /** Fixed text around the entered value, e.g. ["Bearer ", ""] */
  around: [string, string]
  hint: string
}

/** Fixed state offered for a package without a version. */
export interface PastePin {
  kind: 'npm' | 'pypi' | 'git' | 'docker'
  argIndex: number
  /** Argument without a fixed version, as recognized */
  floating: string
  fixed: string
  /** Short text for the UI: "1.2.3", "a92a2f0" */
  label: string
}

export interface PasteServer {
  id: string
  name: string
  /** npx, uvx, Docker, remote server … */
  label: string
  transport: 'http' | 'stdio' | 'sse'
  url: string | null
  command: string | null
  args: PasteArg[]
  fields: PasteField[]
  warnings: string[]
  /** Reason why this entry cannot be set up. */
  unsupported: string | null
  pin: PastePin | null
}

export interface PasteResult {
  token: string
  /** Where it was read: "github.com/owner/repo", "npm: name" … ; null = from the pasted text itself */
  source: string | null
  servers: PasteServer[]
}

export interface PasteAddInput {
  token: string
  serverId: string
  name: string
  /** Field ID → entered value */
  values: Record<string, string>
  pinned: boolean
  /** Command or address exactly as shown; the main process refuses anything else. */
  confirmed: string
}

/** A pinned connector for which there is a newer state. */
export interface ConnectorUpdate {
  id: string
  current: string
  latest: string
  /** Full new command, shown for confirmation */
  command: string
}

const shellWord = (w: string): string => (/^[A-Za-z0-9_@%+=:,./#-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)
/** Unambiguous display of a command: every argument that needs it is quoted. */
export const commandText = (command: string, args: string[]): string => [command, ...args].map(shellWord).join(' ')

export interface FilledPaste {
  command: string | null
  args: string[]
  url: string | null
  /** value null = the value from the pasted text, kept in the main process */
  env: { key: string; value: string | null }[]
  headers: { key: string; value: string | null }[]
  /** Names of required fields without a value */
  missing: string[]
  /** What starts or is called, without secrets */
  shown: string
}

/** Applies the user's entries. Empty optional fields disappear, together with an option that belongs to them. */
export function fillPaste(server: PasteServer, values: Record<string, string>, pinned: boolean): FilledPaste {
  const byId = new Map(server.fields.map((f) => [f.id, f]))
  const valueOf = (f: PasteField): string => (values[f.id] ?? f.default).trim()
  const missing = server.fields.filter((f) => f.required && !f.hasValue && !valueOf(f)).map((f) => f.name)
  const args: string[] = []
  server.args.forEach((a, i) => {
    if (pinned && server.pin?.argIndex === i) return void args.push(server.pin.fixed)
    let empty = false
    const text = a.parts
      .map((p) => {
        if ('text' in p) return p.text
        const f = byId.get(p.field)
        const v = f ? valueOf(f) : ''
        if (v) return f!.around[0] + v + f!.around[1]
        if (f?.required) return `<${f.name}>`
        empty = true
        return ''
      })
      .join('')
    if (!empty) args.push(text)
    else if (a.withPrevious) args.pop()
  })
  const entries = (target: 'env' | 'header'): { key: string; value: string | null }[] =>
    server.fields
      .filter((f) => f.target === target)
      .flatMap((f): { key: string; value: string | null }[] => {
        const v = valueOf(f)
        if (v) return [{ key: f.name, value: f.around[0] + v + f.around[1] }]
        return f.hasValue ? [{ key: f.name, value: null }] : []
      })
  return {
    command: server.command,
    args,
    url: server.url,
    env: server.transport === 'stdio' ? entries('env') : [],
    headers: server.transport === 'stdio' ? [] : entries('header'),
    missing,
    shown: server.transport === 'stdio' ? commandText(server.command ?? '', args) : (server.url ?? '')
  }
}
