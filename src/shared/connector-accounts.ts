// Several accounts per connector ("Gmail · Personal", "Gmail · Work"): each account is its own connector with its own
// sign-in, tied together by `service`. The technical name (gmail, gmail-work) stays stable because permissions and tool
// names hang on it; the account name is free text and can change at any time.

export const MAX_ACCOUNT_LABEL = 40

/** Account name as shown and as passed to the agent: one line, no control characters, no quotes that end the quotation. */
export function cleanAccountLabel(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/["“”„<>[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ACCOUNT_LABEL)
    .trim()
}

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

/** Unused connector name for another account: gmail + "Arbeit" → gmail-arbeit (at most 40 characters). */
export function accountConnectorName(service: string, account: string, taken: Set<string>): string {
  const base = `${service.slice(0, 20)}-${slug(account).slice(0, 16) || 'account'}`.replace(/[-_]+$/, '')
  let name = base
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`
  return name
}

type Named = { name: string; service?: string | null; account?: string | null }

/** What ties the accounts of one service together. */
export const connectorService = (c: Named): string => c.service || c.name

/** Visible name: "gmail · Privat", without an account name just the connector name. */
export const connectorTitle = (c: Named): string => (c.account ? `${connectorService(c)} · ${c.account}` : c.name)

/**
 * System context: which connector is which account. Empty as long as no account has a name – nothing to tell apart then.
 */
export function connectorAccountsNote(list: Named[] | undefined): string {
  const groups = new Map<string, Named[]>()
  for (const c of list ?? []) groups.set(connectorService(c), [...(groups.get(connectorService(c)) ?? []), c])
  const lines = [...groups.values()].filter((g) => g.some((c) => c.account)).flatMap((g) => g.map((c) => `- ${connectorService(c)}, ${c.account ? `account "${c.account}"` : 'account without a name'}: connector "${c.name}"`))
  if (!lines.length) return ''
  return `# Connector accounts
The user has named the accounts behind these connectors. The tools of each connector only reach that one account:
${lines.join('\n')}
Use the account the user names or that the task clearly belongs to, and say which one you used. If several accounts of a service fit: when only reading, you may look in all of them and state the account for each result; before sending, changing or deleting anything, ask which account is meant.`
}
