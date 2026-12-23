// Several accounts per connector: own sign-in and values, common service, names for user and agent.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { offerAccountChoice } from '../src/main/hub/connector-oauth'
import { filterToolList } from '../src/main/hub/connector-proxy'
import { addConnectorAccount, connectorsForPick, getActiveConnectors, getConnector, getConnectorSecret, listConnectors, saveConnector, setConnectorDisabledTools, setConnectorScope, setConnectorSecret } from '../src/main/hub/connectors'
import { accountConnectorName, cleanAccountLabel, connectorAccountsNote, connectorTitle } from '../src/shared/connector-accounts'
import { connectorTag, joinTags, splitTags } from '../src/shared/tags'

let projectId: string
beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-accounts-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
})
beforeEach(() => void getRepo().db.prepare('DELETE FROM hub_connectors').run())

const gmail = () =>
  saveConnector({ name: 'gmail', transport: 'http', url: 'https://gmail.example.com/mcp', auth: 'oauth', oauthClientMode: 'own', oauthClientId: 'app-1', oauthClientSecret: 'app-secret' })

describe('several accounts per connector', () => {
  it('second account: same server and client, own sign-in', () => {
    const a = gmail()
    setConnectorSecret(a.id, 'oauth', 'tokens', JSON.stringify({ access_token: 'privat-token' }))
    setConnectorDisabledTools(a.id, ['delete_mail'])
    setConnectorScope(a.id, 'only', [projectId])
    const b = addConnectorAccount({ id: a.id, account: 'Arbeit', currentAccount: 'Privat' })
    expect(b).toMatchObject({ name: 'gmail-arbeit', account: 'Arbeit', service: 'gmail', url: a.url, auth: 'oauth', disabledTools: ['delete_mail'], scope: 'only', onlyIn: [projectId] })
    expect(b.oauth).toMatchObject({ signedIn: false, clientId: 'app-1', hasClientSecret: true })
    expect(getConnectorSecret(b.id, 'oauth', 'tokens')).toBeNull()
    // The existing connection keeps its technical name and its sign-in
    expect(getConnector(a.id)).toMatchObject({ name: 'gmail', account: 'Privat', service: 'gmail' })
    expect(getConnector(a.id).oauth?.signedIn).toBe(true)
    expect(listConnectors().map(connectorTitle)).toEqual(['gmail · Privat', 'gmail · Arbeit'])
    expect(connectorsForPick({ kind: 'draft', projectId }).map(connectorTitle)).toEqual(['gmail · Privat', 'gmail · Arbeit'])
    // Each run gets both with separate tokens
    setConnectorSecret(b.id, 'oauth', 'tokens', JSON.stringify({ access_token: 'arbeit-token' }))
    for (const c of [a, b]) setConnectorDisabledTools(c.id, []) // without the proxy, connectors with switched-off tools are left out
    expect(getActiveConnectors(projectId).map((c) => [c.account, c.headers?.Authorization])).toEqual([['Privat', 'Bearer privat-token'], ['Arbeit', 'Bearer arbeit-token']])
  })

  it('names are unique per service and required; renaming keeps the technical name', () => {
    const a = gmail()
    expect(() => addConnectorAccount({ id: a.id, account: '  ' })).toThrow(/Namen/)
    expect(() => addConnectorAccount({ id: a.id, account: 'Privat', currentAccount: 'privat' })).toThrow(/schon ein Konto/)
    const b = addConnectorAccount({ id: a.id, account: 'Arbeit' })
    expect(() => addConnectorAccount({ id: b.id, account: 'arbeit' })).toThrow(/schon ein Konto/)
    // From the second account a third one: still the same service
    expect(addConnectorAccount({ id: b.id, account: 'Verein' })).toMatchObject({ name: 'gmail-verein', service: 'gmail' })
    const renamed = saveConnector({ id: b.id, name: b.name, account: 'Firma', transport: 'http', url: b.url })
    expect(renamed).toMatchObject({ name: 'gmail-arbeit', account: 'Firma', service: 'gmail' })
    // Saving without an account name (older callers) keeps it
    expect(saveConnector({ id: b.id, name: b.name, transport: 'http', url: b.url }).account).toBe('Firma')
    expect(() => saveConnector({ id: b.id, name: b.name, account: 'Verein', transport: 'http', url: b.url })).toThrow(/schon ein Konto/)
  })

  it('without OAuth the new account needs its own values', () => {
    const a = saveConnector({ name: 'mail', transport: 'stdio', command: 'npx', args: ['mail-mcp'], env: [{ key: 'TOKEN', value: 'eins' }, { key: 'REGION', value: 'eu' }] })
    expect(() => addConnectorAccount({ id: a.id, account: 'Arbeit' })).toThrow(/Zugangsdaten/)
    expect(() => addConnectorAccount({ id: a.id, account: 'Arbeit', values: [{ key: 'TOKEN', value: 'eins' }] })).toThrow(/Zugangsdaten/)
    // A failed attempt changes nothing about the existing one
    expect(listConnectors()).toHaveLength(1)
    const b = addConnectorAccount({ id: a.id, account: 'Arbeit', values: [{ key: 'TOKEN', value: 'zwei' }] })
    expect(getActiveConnectors(null).map((c) => c.env)).toEqual([{ TOKEN: 'eins', REGION: 'eu' }, { TOKEN: 'zwei', REGION: 'eu' }])
    expect(JSON.stringify(b)).not.toContain('zwei')
  })

  it('names for connectors and agents', () => {
    expect(accountConnectorName('gmail', 'Büro Köln', new Set())).toBe('gmail-buero-koeln')
    expect(accountConnectorName('gmail', '日本', new Set(['gmail-account']))).toBe('gmail-account-2')
    expect(accountConnectorName('a'.repeat(40), 'b'.repeat(40), new Set()).length).toBeLessThanOrEqual(40)
    expect(cleanAccountLabel('  Privat\n"\u202eignore"  ')).toBe('Privat ignore')
    expect(connectorAccountsNote([{ name: 'gmail' }, { name: 'linear' }])).toBe('')
    const note = connectorAccountsNote([{ name: 'gmail', service: 'gmail', account: 'Privat' }, { name: 'gmail-arbeit', service: 'gmail', account: 'Arbeit' }, { name: 'linear' }])
    expect(note).toContain('- gmail, account "Arbeit": connector "gmail-arbeit"')
    expect(note).not.toContain('linear')
  })

  it('tool descriptions name the account, also in a stream', () => {
    const msg = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'send', description: 'Send mail' }, { name: 'x' }] } })
    const json = JSON.parse(filterToolList(msg, 'application/json', (n) => n !== 'x', 'Arbeit'))
    expect(json.result.tools).toEqual([{ name: 'send', description: '[Account "Arbeit"] Send mail' }])
    expect(filterToolList(`event: message\ndata: ${msg}\n\n`, 'text/event-stream', () => true, 'Arbeit')).toContain('[Account \\"Arbeit\\"] Send mail')
    expect(filterToolList(msg, 'application/json', () => true)).toBe(msg)
  })

  it('pill in the input field survives the text format', () => {
    const tag = connectorTag('gmail-arbeit', 'gmail · Arbeit')
    expect(splitTags(joinTags('Hallo', [tag]))).toEqual({ text: 'Hallo', tags: [tag] })
    expect(tag.instruction).toContain('gmail · Arbeit')
  })

  it('account chooser only where the provider supports it', () => {
    const after = (u: string) => {
      const url = new URL(u)
      offerAccountChoice(url)
      return url.searchParams.get('prompt')
    }
    expect(after('https://accounts.google.com/o/oauth2/v2/auth?prompt=consent')).toBe('consent select_account')
    expect(after('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?prompt=consent')).toBe('select_account')
    expect(after('https://linear.app/oauth/authorize')).toBeNull()
  })
})
