// Another account for a connector that is already set up: same server, own name, own sign-in ("Gmail · Work").
import { useState } from 'react'
import type { ConnectorView } from '@shared/api/hub'
import { cleanAccountLabel, connectorService, MAX_ACCOUNT_LABEL } from '@shared/connector-accounts'
import { Button, Field, inputCls, Modal, Spinner } from '../ui'
import { useShare } from './OtherDevices'
import { act } from '../../lib/api'
import { cx } from '../../lib/format'
import { t } from '@shared/i18n'

const joinArgs = (args: string[]) => args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')
const splitArgs = (line: string) => [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3])

export function AccountDialog({ from, onClose, onAdded }: { from: ConnectorView; onClose: () => void; onAdded: (c: ConnectorView, share: () => void) => void }) {
  const [account, setAccount] = useState('')
  const [current, setCurrent] = useState('')
  const [args, setArgs] = useState(joinArgs(from.args))
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const share = useShare()
  const service = connectorService(from)
  const existing = from.account || cleanAccountLabel(current)
  const oauth = from.auth === 'oauth'
  const fields = from.transport === 'stdio' ? from.env : from.headers
  const same = !!cleanAccountLabel(account) && cleanAccountLabel(account).toLowerCase() === existing.toLowerCase()
  // Without OAuth the account is in the values: at least one has to differ
  const unchanged = !oauth && (fields.length > 0 || from.transport === 'stdio') && !Object.values(values).some((v) => v.trim()) && args === joinArgs(from.args)
  const submit = async () => {
    if (busy || !cleanAccountLabel(account) || same || unchanged) return
    setBusy(true)
    const added = await act('hub.connectors.addAccount', {
      id: from.id,
      account,
      ...(from.account ? {} : { currentAccount: current }),
      ...(from.transport === 'stdio' ? { args: splitArgs(args) } : {}),
      values: fields.map((f) => ({ key: f.key, value: values[f.key]?.trim() || null }))
    })
    setBusy(false)
    if (added) onAdded(added, () => share.send(added))
  }
  return (
    <Modal
      title={t('Another account for “{name}”', { name: service })}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={busy || !cleanAccountLabel(account) || same || unchanged} onClick={() => void submit()}>
            {busy ? <Spinner /> : null} {oauth ? t('Add and sign in') : t('Add and check')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <Field label={t('Name of the new account')} hint={same ? t('This name is already taken.') : t('This is how you and the agents tell the accounts apart.')}>
          <input autoFocus className={inputCls} maxLength={MAX_ACCOUNT_LABEL} value={account} onChange={(e) => setAccount(e.target.value)} placeholder={t('e.g. Work')} />
        </Field>
        {!from.account && (
          <Field label={t('Name of the account connected so far (optional)')}>
            <input className={inputCls} maxLength={MAX_ACCOUNT_LABEL} value={current} onChange={(e) => setCurrent(e.target.value)} placeholder={t('e.g. Personal')} />
          </Field>
        )}
        {from.transport === 'stdio' && (
          <Field label={t('Arguments')} hint={t('Spaces separate, "…" groups')}>
            <input className={cx(inputCls, 'font-mono')} value={args} onChange={(e) => setArgs(e.target.value)} />
          </Field>
        )}
        {fields.map((f) => (
          <Field key={f.key} label={f.key}>
            <input
              type="password"
              autoComplete="off"
              className={inputCls}
              value={values[f.key] ?? ''}
              onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
              placeholder={t('Empty = same as the existing account')}
            />
          </Field>
        ))}
        <p className="m-0 text-xs leading-normal text-muted">
          {oauth
            ? t('Sign-in opens in your browser. If you are still signed in there with the other account, switch accounts on that page first.')
            : t('Enter the credentials of the new account. They are stored encrypted, separately from the other account.')}
        </p>
        {share.box}
        {/* Enter submits, also with several fields */}
        <button type="submit" className="hidden" tabIndex={-1} aria-hidden />
      </form>
    </Modal>
  )
}
