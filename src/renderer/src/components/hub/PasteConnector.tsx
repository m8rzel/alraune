// "Paste a link or configuration": the field at the top of "Add connector" and the preview that follows. The preview
// shows the exact command; only confirming it saves the connector and starts it for the first check.
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, FolderOpen, Globe, KeyRound, Package, TriangleAlert } from 'lucide-react'
import type { ConnectorView } from '@shared/api/hub'
import { fillPaste, type PasteField, type PasteResult } from '@shared/connector-paste'
import { PRODUCT_NAME } from '@shared/brand'
import { t, tn } from '@shared/i18n'
import { Checkbox, Radio, RadioGroup } from '../controls'
import { useShare } from './OtherDevices'
import { Button, Field, inputCls, Modal, Spinner, textareaCls } from '../ui'
import { act, friendlyError, invoke } from '../../lib/api'
import { cx } from '../../lib/format'

export function PasteBox({ onRead }: { onRead: (r: PasteResult) => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = useRef(0)
  useEffect(() => () => void run.current++, [])
  const read = async (value: string) => {
    if (!value.trim()) return
    const mine = ++run.current
    setBusy(true)
    setError(null)
    try {
      const r = await invoke('hub.connectors.pasteRead', value)
      if (mine === run.current) onRead(r)
    } catch (e) {
      if (mine === run.current) setError(friendlyError(e))
    } finally {
      if (mine === run.current) setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <Field label={t('Paste a link or configuration')} hint={t('GitHub, npm or PyPI link, JSON or TOML block, a command such as “npx -y …” or the address of a server. Reading starts nothing.')}>
        <textarea
          autoFocus
          rows={3}
          spellCheck={false}
          className={cx(textareaCls, 'font-mono text-[12.5px]')}
          placeholder="https://github.com/owner/repo"
          value={text}
          onChange={(e) => {
            // A read that is still running belongs to the old text
            run.current++
            setBusy(false)
            setError(null)
            setText(e.target.value)
          }}
          onPaste={(e) => {
            // Pasted into the empty field: read right away
            const pasted = e.clipboardData.getData('text/plain')
            if (text.trim() || !pasted.trim()) return
            e.preventDefault()
            setText(pasted)
            void read(pasted)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void read(text)
          }}
        />
      </Field>
      {error && (
        <div role="alert" className="flex items-start gap-2 text-[13px] leading-normal text-danger">
          <TriangleAlert size={14} className="mt-0.5 flex-none" /> {error}
        </div>
      )}
      <Button className="self-start" disabled={busy || !text.trim()} onClick={() => void read(text)}>
        {busy && <Spinner />} {busy ? t('Reading …') : t('Read')}
      </Button>
    </div>
  )
}

function ValueField({ f, value, onChange }: { f: PasteField; value: string; onChange: (v: string) => void }) {
  const path = f.kind === 'folder' || f.kind === 'file'
  const around = f.around[0] || f.around[1] ? t('Inserted as “{template}”.', { template: `${f.around[0]}…${f.around[1]}` }) : ''
  const pick = async () => {
    const p = await act('hub.connectors.pickPath', f.kind === 'file' ? 'file' : 'folder')
    if (p) onChange(p)
  }
  return (
    <div className="flex items-end gap-2">
      <Field label={f.required ? f.name : t('{name} (optional)', { name: f.name })} hint={[f.hint, around].filter(Boolean).join(' ') || undefined}>
        <span className="flex gap-2">
          <input
            aria-label={f.name}
            className={cx(inputCls, 'font-mono text-[13px]')}
            type={f.kind === 'secret' ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            placeholder={f.hasValue ? t('•••••• (from your text)') : f.kind === 'secret' ? t('Enter key') : path ? (f.required ? t('Choose …') : t('Leave empty to omit it')) : t('Value')}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
          {path && (
            <Button className="h-9 flex-none" onClick={() => void pick()}>
              <FolderOpen size={14} /> {t('Choose')}
            </Button>
          )}
        </span>
      </Field>
    </div>
  )
}

export function PasteReview({
  result,
  onBack,
  onClose,
  onChanged,
  onSignIn
}: {
  result: PasteResult
  onBack: () => void
  onClose: () => void
  onChanged: () => void
  /** Saved, needs signing in with the provider (closes the dialog) */
  onSignIn: (c: ConnectorView) => void
}) {
  const servers = result.servers
  const [serverId, setServerId] = useState((servers.find((s) => !s.unsupported) ?? servers[0]).id)
  const server = servers.find((s) => s.id === serverId)!
  const [names, setNames] = useState<Record<string, string>>({})
  const name = names[serverId] ?? server.name
  // Field IDs repeat between servers: keep the entries per server
  const [entered, setEntered] = useState<Record<string, Record<string, string>>>({})
  const values = entered[serverId] ?? {}
  const [pin, setPin] = useState(true)
  const share = useShare()
  const [step, setStep] = useState<'edit' | 'checking'>('edit')
  const [saved, setSaved] = useState<Record<string, { c: ConnectorView; signIn: boolean }>>({})
  const done = saved[serverId]
  const ok = done?.c.status === 'ok'
  const local = server.transport === 'stdio'
  const filled = fillPaste(server, values, pin)
  const busy = step === 'checking'

  const save = async () => {
    setStep('checking')
    const r = await act('hub.connectors.pasteAdd', { token: result.token, serverId, name: name.trim(), values, pinned: pin, confirmed: filled.shown })
    if (r) {
      onChanged()
      const c = r.needsSignIn ? r.connector : await act('hub.connectors.check', r.connector.id)
      setSaved((s) => ({ ...s, [serverId]: { c: c ?? r.connector, signIn: r.needsSignIn } }))
      // Corrected and checked again: it is already on its way or waiting
      if (!done) share.send(r.connector)
      onChanged()
    }
    setStep('edit')
  }
  const next = servers.find((s) => !s.unsupported && !saved[s.id])
  const finished = ok || done?.signIn

  return (
    <Modal
      title={t('Add connector')}
      onClose={onClose}
      width={620}
      footer={
        finished ? (
          <>
            {next && !result.source && (
              <Button variant="ghost" onClick={() => setServerId(next.id)}>
                {t('Add “{name}” too', { name: next.name })}
              </Button>
            )}
            {done.signIn ? (
              <Button variant="primary" onClick={() => onSignIn(done.c)}>
                <KeyRound size={14} /> {t('Sign in')}
              </Button>
            ) : (
              <Button variant="primary" onClick={onClose}>
                {t('Done', undefined, 'button')}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {done ? t('Close') : t('Cancel')}
            </Button>
            <Button variant="primary" disabled={busy || !!server.unsupported || filled.missing.length > 0 || !name.trim()} onClick={() => void save()}>
              {busy && <Spinner />} {done ? t('Save and check again') : local ? t('Confirm and start') : t('Save and check')}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2 text-xs text-muted">
          <button type="button" className="flex items-center gap-1 hover:text-ink disabled:opacity-50" disabled={busy} onClick={onBack}>
            <ArrowLeft size={13} /> {t('Back')}
          </button>
          <span>·</span>
          <span className="truncate">{result.source ? t('Read from {source}', { source: result.source }) : t('Read from your text')}</span>
        </div>

        {servers.length > 1 && !finished && (
          <RadioGroup label={t('Which server?')} className="flex max-h-[200px] flex-col gap-0.5 overflow-y-auto rounded-[10px] border border-line2 p-1.5">
            {servers.map((s) => (
              <label key={s.id} className={cx('flex items-start gap-2 rounded-md px-2 py-1.5 text-[13px]', s.id === serverId && 'bg-hover', s.unsupported && 'opacity-60')}>
                <Radio className="mt-0.5" label={`${s.name} ${s.label}`} checked={s.id === serverId} onSelect={() => !busy && setServerId(s.id)} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-1.5">
                    {s.name} <span className="text-muted">· {s.label}</span>
                    {saved[s.id]?.c.status === 'ok' && <Check size={13} className="text-ok" />}
                  </span>
                  <span className="truncate font-mono text-[11px] text-muted">{s.unsupported ? '' : fillPaste(s, {}, false).shown}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        )}

        {server.unsupported ? (
          <div className="flex items-start gap-2 text-[13px] leading-normal text-warn">
            <TriangleAlert size={14} className="mt-0.5 flex-none" /> {server.unsupported}
          </div>
        ) : finished ? (
          <Result c={done.c} signIn={done.signIn} local={local} withKey={server.fields.some((f) => f.kind === 'secret' && (values[f.id] || f.hasValue))} />
        ) : (
          <>
            <Field label={t('Name')}>
              <input className={inputCls} value={name} disabled={busy} onChange={(e) => setNames({ ...names, [serverId]: e.target.value })} />
            </Field>

            {server.fields.length > 0 && (
              <div className="flex flex-col gap-3">
                {[...server.fields].sort((a, b) => Number(b.required) - Number(a.required)).map((f) => (
                  <ValueField key={`${serverId}:${f.id}`} f={f} value={values[f.id] ?? f.default} onChange={(v) => setEntered({ ...entered, [serverId]: { ...values, [f.id]: v } })} />
                ))}
                {server.fields.some((f) => f.kind === 'secret') && <span className="-mt-1 text-xs text-muted">{t('Keys are stored encrypted on this device and never shown again.')}</span>}
              </div>
            )}

            <div className="flex flex-col gap-2 rounded-[10px] border border-line2 bg-raised p-3">
              <span className="flex items-center gap-1.5 text-xs font-medium text-text2">
                {local ? <Package size={13} /> : <Globe size={13} />}
                {local ? t('This command will be started:') : t('This address will be called:')}
              </span>
              <code className="block break-all font-mono text-[12px] leading-normal text-ink">{filled.shown}</code>
              {server.warnings.map((w) => (
                <span key={w} className="flex items-start gap-1.5 text-xs leading-normal text-warn">
                  <TriangleAlert size={12} className="mt-0.5 flex-none" /> {w}
                </span>
              ))}
              {server.pin && (
                <label className="flex items-start gap-2 text-[13px]">
                  <Checkbox className="mt-0.5" checked={pin} disabled={busy} onChange={setPin} label={t('Pin to version {version}', { version: server.pin.label })} />
                  <span className="flex flex-col">
                    {t('Pin to version {version}', { version: server.pin.label })}
                    <span className="text-xs text-muted">{pin ? t('Newer versions are shown on the connector and only come with your click.') : t('Every start may load a newer version without asking.')}</span>
                  </span>
                </label>
              )}
            </div>

            {!done && share.box}

            {done?.c.status === 'error' && !busy && (
              <div role="alert" className="flex items-start gap-2 break-words text-[13px] leading-normal text-danger">
                <TriangleAlert size={14} className="mt-0.5 flex-none" />
                <span className="min-w-0">{t('Saved, but not working yet: {detail}', { detail: done.c.statusDetail ?? '' })}</span>
              </div>
            )}
            <span className="text-xs leading-normal text-muted">
              {busy && local
                ? t('Starting. The first time the package is loaded, that can take a minute or two.')
                : local
                  ? t('From then on the server starts by itself when a thread needs it and ends a few minutes afterwards.')
                  : t('Credentials and sign-in stay in {product}; threads reach the server through {product}.', { product: PRODUCT_NAME })}
            </span>
          </>
        )}
      </div>
    </Modal>
  )
}

function Result({ c, signIn, local, withKey }: { c: ConnectorView; signIn: boolean; local: boolean; withKey: boolean }) {
  if (signIn) return <p className="m-0 text-[13px] leading-normal text-text2">{t('“{name}” is saved. The provider asks you to sign in in the browser.', { name: c.name })}</p>
  return (
    <div className="flex flex-col gap-3">
      <span className="flex items-center gap-2 text-[14px] font-medium">
        <Check size={16} className="text-ok" /> {t('“{name}” is running', { name: c.name })}
        <span className="font-normal text-muted">· {tn(c.toolInfo.length, '{count} tool', '{count} tools')}</span>
      </span>
      {c.toolInfo.length > 0 && (
        <ul className="m-0 flex max-h-[300px] list-none flex-col overflow-y-auto rounded-[10px] border border-line-soft p-0">
          {c.toolInfo.map((tool) => (
            <li key={tool.name} className="flex flex-col gap-0.5 border-b border-line-soft px-3 py-2 last:border-b-0">
              <span className="font-mono text-[12px] text-ink">{tool.name}</span>
              {tool.description && <span className="line-clamp-2 text-xs leading-normal text-muted">{tool.description}</span>}
            </li>
          ))}
        </ul>
      )}
      {/* Many servers list their tools without ever using the key */}
      {withKey && <span className="text-xs leading-normal text-muted">{t('Some servers only check the key when a tool is used for the first time.')}</span>}
      {local && <span className="text-xs leading-normal text-muted">{t('From then on the server starts by itself when a thread needs it and ends a few minutes afterwards.')}</span>}
    </div>
  )
}
