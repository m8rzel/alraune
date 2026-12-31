// Which cards the desk buddy may answer, and with which options. Everything here is a restriction: the device can only pick
// an option this file put on its list, for the card as it was shown, once, while the card is still open in the database.
import type { PermissionCheck } from '@shared/api/phase2'
import { decisionAsk, plainBlock } from '@shared/decision-card'
import { permissionCardView } from '@shared/permission-card'
import type { Decision } from '@shared/types'
import { createHash } from 'node:crypto'
import { deviceText } from './text'

export interface CardView {
  permission: boolean
  title: string
  text: string
  /** Only shown, to be confirmed on the Mac. */
  readOnly: boolean
  /** Options for the device; empty with readOnly. id = option ID of the decision. */
  options: { id: string; label: string }[]
}

const TITLE_MAX = 60
const TEXT_MAX = 260
const OPTION_MAX = 34
const MAX_OPTIONS = 4

/** Permission for more than this one time. */
const LASTING =
  /sitzung|\bsession|\bimmer\b|dauerhaft|grundsätzlich|künftig|\balways\b|permanent|\bforever\b|from now on|unrestricted|uneingeschränkt|alle projekte|all projects|ohne nachfrag|without asking/i

/**
 * Words behind which something sensitive may be: push and release, elevated rights, keys, payments, lasting permissions, deleting.
 * Only used to refuse, so a harmless hit just means "confirm on the Mac".
 */
const SENSITIVE_WORDS = [
  /\b(?:git\s+)?push(?:en|t|ed|ing)?\b|gepusht|\bforce\b|\bmerg(?:e|en|ed|ing)\b|zusammenführ|pull request|\bPR\b/i,
  /pushe|hochlad|hochgelad|hochzulad|\bupload|übertrag|github|gitlab|bitbucket|\borigin\b|\bremote\b|\bupstream\b|\bregistry\b/i,
  /deploy|ausroll|ausliefer|veröffentlich|publish|\breleas|\bproduktiv|\bproduction\b|\bprod\b|\blive\b|\bonline\b|\bserver\b|app store/i,
  /\bsudo\b|\broot\b|\badmin|administrator|elevated/i,
  /passw|kennw|schlüssel|(?:\b|_|api)keys?\b|keychain|token|secret|geheim|credential|zugangsdaten|anmeld|\blog\s?in\b|\bsign[\s-]?in\b|\.env\b|zertifikat|certificate|\bssh\b/i,
  /zahl(?:en|ung|bar|st|t)|bezahl|kauf|kosten|gebühr|\babo|rechnung|überweis|payment|\bpay\b|\bpaid\b|purchase|\bbuy\b|billing|invoice|subscri|stripe|paypal|\bcosts?\b|[€$]\s?\d|\d\s?(?:€|\$|euro?\b|dollar|usd\b)/i,
  /bestell|\border|\bbuch(?:en|e|t|ung)|gebucht|\bbook|tarif|upgrade|\bpreis|\bpric|guthaben|credit|vertrag|contract|spende|donat|\btrial\b|checkout|kredit|registrier|\bregister|reservier|\breserve/i,
  /freigeb|freigab|freizugeb|zugriff|\baccess|erlaub|\ballow|genehmig|approv|berechtig|\brechte\b|freischalt|permission|(?:nicht|nie) (?:mehr|wieder|erneut|nochmal) (?:nach)?frag|ask (?:me )?again|autom?atisch zu/i,
  LASTING,
  /lösch|\bleer(?:e|en|t)\b|\bempty\b|\bclear\b|entfern|delete|remove|\bdrop\b|\bwipe|überschreib|overwrite|zurücksetz|\breset\b|\brm\b|verw[eo]rf|discard/i,
  /sende|senden|verschick|abschick|\bsend\b|\bmail\b|e-mail|\bcommit/i
]

export const mentionsSensitive = (text: string): boolean => SENSITIVE_WORDS.some((re) => re.test(text))

/** Program → first words after it that only check, build or look. Scripts run the project's own code, as a test does. */
const PLAIN_COMMANDS: Record<string, RegExp> = {
  git: /^(status|diff|log|show|blame|shortlog|rev-parse|ls-files)$/,
  npm: /^(test|run (test|build|lint|typecheck|check|format)|ls|outdated)$/,
  pnpm: /^(test|build|lint|typecheck|run (test|build|lint|typecheck|check|format)|ls|outdated)$/,
  yarn: /^(test|build|lint|typecheck|run (test|build|lint|typecheck|check|format))$/,
  bun: /^(test|run (test|build|lint|typecheck|check|format))$/,
  cargo: /^(test|build|check|clippy|fmt)$/,
  go: /^(test|build|vet)$/,
  swift: /^(test|build)$/,
  tsc: /^$/,
  pytest: /^$/,
  ls: /^$/,
  pwd: /^$/,
  wc: /^$/
}

const PLAIN_OPTIONS = /^(--|-[aAhlqrsvwx1]{1,3}|-\d{1,4}|--(all|cached|staged|stat|oneline|short|name-only|name-status|no-color|color|verbose|silent|quiet|noEmit|run|watch=false|release|workspaces?|if-present|coverage|bail|version))$/

/** One command (or several with &&) from the list, of plain words only: no pipes, redirects, variables, quotes or globs. */
export function isPlainShell(command: string): boolean {
  return command.split(' && ').every((part) => {
    if (!/^[A-Za-z0-9 _.:@=,-]+$/.test(part)) return false
    const [program, ...rest] = part.trim().split(/ +/)
    const known = Object.hasOwn(PLAIN_COMMANDS, program) ? PLAIN_COMMANDS[program] : undefined
    if (!known) return false
    // Only options known to change nothing but the output: others load, write or run something else
    if (rest.some((w) => w.startsWith('-') && !PLAIN_OPTIONS.test(w))) return false
    if (known.source === '^$') return true
    const words = rest[0] === 'run' ? rest.slice(0, 2) : rest.slice(0, 1)
    return known.test(words.join(' '))
  })
}

/** Changes when anything about the card changes; answers only count for the version that was shown. */
export function fingerprint(d: Decision): string {
  return createHash('sha256').update(JSON.stringify([d.id, d.kind, d.status, d.question, d.options, d.meta])).digest('hex')
}

/**
 * How the card looks on the device. `check` judges the command of a permission card by the strictest view
 * (strictCheck in service.ts), independent of what the user switched off for themselves.
 */
export function cardView(d: Decision, check: (d: Decision, command: string) => PermissionCheck): CardView {
  const permission = d.kind === 'permission'
  const card = permissionCardView(d)
  // A question with its own explanation: both are shown, background too, so nothing is answered without having been on the display
  const ask = permission ? null : decisionAsk(d)
  const title = deviceText(permission ? card.title : ask ? plainBlock(ask.question) : d.question, permission ? TITLE_MAX : TITLE_MAX + TEXT_MAX)
  const text = permission
    ? deviceText([card.target, card.note].filter(Boolean).join(' · '), TEXT_MAX)
    : deviceText([ask?.explanation, ask?.background].filter((p) => !!p).map((p) => plainBlock(p!)).join('\n'), TEXT_MAX)
  // Only shown: the device does not get the command or address, it could contain anything
  const view = (options: CardView['options']): CardView => ({ permission, title: title.text, text: options.length ? text.text : '', readOnly: options.length === 0, options })

  // Shortened, a path taken out, characters missing: nobody can approve what they do not see
  if (!title.exact || !text.exact) return view([])
  if (d.status !== 'open') return view([])

  if (permission) return view(onceOrDeny(d, check))
  if (d.kind !== 'choice') return view([])

  if (d.options.length < 1 || d.options.length > MAX_OPTIONS) return view([])
  if (mentionsSensitive([d.question, ask?.question ?? '', ask?.explanation ?? '', ask?.background ?? '', d.recommendation ?? '', ...d.options.flatMap((o) => [o.label, o.description ?? ''])].join('\n'))) return view([])
  const options = d.options.map((o) => ({ id: o.id, label: deviceText(o.label, OPTION_MAX) }))
  // An explanation the display does not show belongs to the choice too
  if (options.some((o) => !o.label.exact || !o.label.text) || d.options.some((o) => o.description)) return view([])
  if (new Set(options.map((o) => o.label.text)).size !== options.length) return view([])
  return view(options.map((o) => ({ id: o.id, label: o.label.text })))
}

/**
 * Permission cards: only plain development commands, and only "once" or "deny". Connectors, forms, apps, simulators, file
 * changes and everything new are answered on the Mac. Websites too: "once" lasts there until the browser window closes.
 */
function onceOrDeny(d: Decision, check: (d: Decision, command: string) => PermissionCheck): CardView['options'] {
  if (d.options.length < 2) return []
  if (!isPlainCommand(d, check)) return []
  // By construction the first option is the one-time permission and the last one denies (permissionCardOptions in mcp/tools.ts)
  const first = d.options[0]
  const last = d.options[d.options.length - 1]
  const labels = [deviceText(first.label, OPTION_MAX), deviceText(last.label, OPTION_MAX)]
  if (labels.some((l) => !l.exact) || LASTING.test(first.label)) return []
  return [
    { id: first.id, label: labels[0].text },
    { id: last.id, label: labels[1].text }
  ]
}

function isPlainCommand(d: Decision, check: (d: Decision, command: string) => PermissionCheck): boolean {
  const input = d.meta?.input as Record<string, unknown> | undefined
  if (d.meta?.toolName !== 'Bash' || !input || typeof input.command !== 'string') return false
  if (d.meta.sensitive) return false
  // Anything besides the command itself (sandbox switched off …) would not be visible on the display
  if (Object.keys(input).some((k) => !['command', 'description', 'timeout'].includes(k))) return false
  // The card must show exactly this command
  if (permissionCardView(d).target !== input.command) return false
  if (mentionsSensitive(input.command) || !isPlainShell(input.command)) return false
  try {
    return check(d, input.command).verdict === 'allow'
  } catch {
    return false
  }
}
