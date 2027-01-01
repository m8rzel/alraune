// Harness, account, model and effort in one sheet, as in the desktop's popover (composer/HarnessPicker.tsx): for a thread, a
// project's coordinator, a new chat and Runa. Nothing changes until "Apply". The composer shows the choice as a button.
import { useState } from 'react'
import { TextInput, View } from 'react-native'
import { Waypoints } from 'lucide-react-native'
import type { HarnessId, HarnessInfo } from '@/api/contract'
import { t } from '@/i18n'
import { effortLabel, HARNESS_EFFORTS, HARNESS_ORDER, harnessMeta } from '@/lib/format'
import { fonts, useTheme } from '@/theme'
import { BottomSheet, SheetList, type SheetItem } from './Sheet'
import { Button, Chip, HarnessBadge, Label, Loading, Notice, Segmented, Txt } from './ui'

export type SwitchMode = 'once' | 'rule'

export interface Engine {
  /** null = the Mac decides (`auto`). */
  harness: HarnessId | null
  model: string | null
  effort: string | null
}
export interface EngineChoice extends Engine {
  /** Only if an account was picked. */
  accountId: string | null
  mode: SwitchMode
}

export const AUTO_ENGINE: Engine = { harness: null, model: null, effort: null }

/** "opus · High"; without a model the harness itself. */
export const engineShort = (e: Engine, auto: string): string =>
  e.harness ? [e.model ?? harnessMeta(e.harness).label, e.effort ? effortLabel(e.effort) : null].filter(Boolean).join(' · ') : auto

/** "Claude Code · opus · High" */
export const engineLong = (e: Engine, auto: string): string =>
  e.harness ? [harnessMeta(e.harness).label, e.model, e.effort ? effortLabel(e.effort) : null].filter(Boolean).join(' · ') : auto

/** Plain names only, the Mac refuses everything else (OPTION_RE in src/main/handoff/remote.ts). */
const MODEL_RE = /^[A-Za-z0-9][\w.:[\]-]{0,79}$/

export interface EngineSheetProps {
  visible: boolean
  onClose: () => void
  title: string
  note?: string | null
  harnesses: HarnessInfo[] | undefined
  error?: string | null
  applyDisabled?: boolean
  value: Engine
  /** Entry for "no fixed harness". */
  auto?: { label: string; subtitle: string }
  /** Why the harness cannot be changed here; the current one stays usable. */
  harnessLocked?: string | null
  /** Why there is no model and effort here. */
  modelLocked?: string | null
  /** Account in use per harness (missing = default account); fixed: why it cannot be changed. */
  accounts?: { ids: Partial<Record<HarnessId, string>>; fixed: (h: HarnessId) => string | null; note?: string }
  /** Thread: what it runs with now. Another harness asks whether to remember it; picking this one again takes the switch back. */
  current?: Engine
  /** Switch already chosen for the next message. */
  mode?: SwitchMode
  /** true = done, the sheet closes. */
  onApply: (e: EngineChoice) => Promise<boolean>
}

export function EngineSheet(p: EngineSheetProps) {
  // The draft starts with the current state on every opening
  const [opened, setOpened] = useState(0)
  const [wasVisible, setWasVisible] = useState(false)
  if (p.visible !== wasVisible) {
    setWasVisible(p.visible)
    if (p.visible) setOpened(opened + 1)
  }
  return <Draft key={opened} {...p} />
}

function Draft({ visible, onClose, title, note, harnesses, error, applyDisabled, value, auto, harnessLocked, modelLocked, accounts, current, mode = 'once', onApply }: EngineSheetProps) {
  const { c } = useTheme()
  const [e, setE] = useState<EngineChoice>({ harness: value.harness, model: value.model, effort: value.effort, accountId: null, mode })
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<EngineChoice>) => setE((x) => ({ ...x, ...patch }))

  const info = harnesses?.find((h) => h.id === e.harness)
  const models = [...new Set([...(info?.models ?? []), ...(value.harness === e.harness && value.model ? [value.model] : []), ...(e.model ? [e.model] : [])])]
  const efforts = e.harness ? HARNESS_EFFORTS[e.harness] : []
  const accountIn = (h: HarnessInfo): string | undefined => (h.id === e.harness && e.accountId) || accounts?.ids[h.id] || h.accounts?.find((a) => a.isDefault)?.id
  const accountId = info && accounts ? accountIn(info) : undefined
  const fixed = e.harness ? (accounts?.fixed(e.harness) ?? null) : null
  const switching = !!current && !!e.harness && e.harness !== current.harness
  const typed = custom.trim()
  const badModel = !!typed && !MODEL_RE.test(typed)
  const chosen: EngineChoice = typed && !badModel ? { ...e, model: typed } : e
  const originalAccount = e.harness ? accounts?.ids[e.harness] ?? info?.accounts?.find((a) => a.isDefault)?.id : undefined
  const changed = chosen.harness !== value.harness || chosen.model !== value.model || chosen.effort !== value.effort || (!!chosen.accountId && chosen.accountId !== originalAccount) || (switching && chosen.mode !== mode)

  const items: SheetItem[] = HARNESS_ORDER.flatMap((id) => {
    const h = harnesses?.find((x) => x.id === id)
    if (!h) return []
    // Signed in or not is a matter of the account in use
    const status = (accounts ? h.accounts?.find((a) => a.id === accountIn(h))?.status : null) ?? h.status
    const why = status === 'not_installed' || !h.installed ? t('not installed') : status === 'not_logged_in' ? t('not signed in, only possible on the Mac') : harnessLocked && id !== value.harness ? harnessLocked : undefined
    // The one in use stays selectable, so that its model can be changed in any case
    return [{ id, label: harnessMeta(id).label, left: <HarnessBadge harness={id} size={26} />, subtitle: status === 'error' ? t('State uncertain') : null, disabledHint: id === value.harness || id === current?.harness ? undefined : why }]
  })
  const autoItem: SheetItem[] = auto ? [{ id: '', label: auto.label, subtitle: auto.subtitle, left: <AutoBadge />, disabledHint: harnessLocked && value.harness ? harnessLocked : undefined }] : []

  const pick = (id: string) => {
    if (id === (e.harness ?? '')) return
    setCustom('')
    // Model and effort belong to the harness
    const known = [value, current].find((x) => x && (x.harness ?? '') === id)
    if (known) set({ harness: known.harness, model: known.model, effort: known.effort, accountId: null })
    else set({ harness: (id || null) as HarnessId | null, model: null, effort: null, accountId: null })
  }
  const apply = async () => {
    setBusy(true)
    const ok = await onApply(chosen)
    setBusy(false)
    if (ok) onClose()
  }

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={title}
      footer={
        <View style={{ paddingHorizontal: 20, paddingTop: 10, gap: 10, borderTopWidth: 1, borderTopColor: c.line }}>
          {switching ? (
            <>
              <Segmented<SwitchMode>
                options={[
                  { id: 'once', label: t('Just this once') },
                  { id: 'rule', label: t('Remember as a rule') },
                ]}
                value={e.mode}
                onChange={(mode) => set({ mode })}
              />
              <Txt size={12.5} color={c.muted}>
                {e.mode === 'rule' ? t('Tasks of this kind go to {harness} from now on.', { harness: harnessMeta(e.harness ?? '').label }) : t('Switches with your next message. The history goes along.')}
              </Txt>
            </>
          ) : null}
          <Button title={t('Apply')} onPress={() => void apply()} busy={busy} disabled={!changed || badModel || applyDisabled} style={{ borderRadius: 22 }} />
        </View>
      }
    >
      {note ? (
        <Txt size={12.5} color={c.muted} style={{ paddingHorizontal: 12, paddingBottom: 4 }}>
          {note}
        </Txt>
      ) : null}
      {error ? <Notice tone="error" text={error} /> : null}
      {!harnesses && !error ? <Loading /> : null}
      <Section title="Harness" />
      <SheetList items={[...autoItem, ...items]} selected={e.harness ?? ''} onSelect={pick} />

      {info?.accounts?.length && accounts ? (
        <>
          <Section title={t('Account')} />
          {accounts.note ? (
            <Txt size={12.5} color={c.muted} style={{ paddingHorizontal: 12 }}>{accounts.note}</Txt>
          ) : null}
          <SheetList
            items={info.accounts
              .filter((a) => !fixed || a.id === accountId)
              .map((a) => ({
                id: a.id,
                label: a.label,
                subtitle: fixed ?? a.plan,
                disabledHint: a.status === 'not_logged_in' && a.id !== accountId ? t('not signed in, only possible on the Mac') : undefined,
                inactive: !!fixed,
              }))}
            selected={accountId}
            onSelect={(id) => set({ accountId: id === (accounts.ids[info.id] ?? info.accounts?.find((a) => a.isDefault)?.id) ? null : id })}
          />
        </>
      ) : null}

      {e.harness && modelLocked ? (
        <Txt size={12.5} color={c.muted} style={{ paddingHorizontal: 12, paddingTop: 12 }}>
          {modelLocked}
        </Txt>
      ) : null}
      {e.harness && !modelLocked ? (
        <>
          <Section title={t('Model')} />
          <SheetList
            items={[{ id: '', label: t('Default'), subtitle: t('the harness chooses') }, ...models.map((m) => ({ id: m, label: m }))]}
            selected={typed ? null : (e.model ?? '')}
            onSelect={(m) => {
              setCustom('')
              set({ model: m || null })
            }}
          />
          <TextInput
            value={custom}
            onChangeText={setCustom}
            placeholder={t('Enter another model')}
            placeholderTextColor={c.muted}
            accessibilityLabel={t('Enter another model')}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            style={{ marginHorizontal: 12, marginTop: 4, height: 44, borderWidth: 1, borderColor: badModel ? c.danger : typed ? c.accent : c.line2, borderRadius: 12, paddingHorizontal: 12, fontFamily: fonts.regular, fontSize: 15, color: c.ink, backgroundColor: c.bg }}
          />
          {badModel ? (
            <Txt size={12.5} color={c.danger} style={{ paddingHorizontal: 12, paddingTop: 4 }}>
              {t('Only the plain name, without spaces.')}
            </Txt>
          ) : null}
          {efforts.length ? (
            <>
              <Section title={t('Effort')} />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 12, paddingVertical: 4 }}>
                {[null, ...efforts].map((x) => (
                  <Chip key={x ?? ''} variant={e.effort === x ? 'on' : 'default'} onPress={() => set({ effort: x })}>
                    {effortLabel(x)}
                  </Chip>
                ))}
              </View>
            </>
          ) : null}
        </>
      ) : null}
      <View style={{ height: 12 }} />
    </BottomSheet>
  )
}

const Section = ({ title }: { title: string }) => <Label style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 2 }}>{title}</Label>

export function AutoBadge({ size = 26 }: { size?: number }) {
  const { c } = useTheme()
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.3, alignItems: 'center', justifyContent: 'center', backgroundColor: c.accentSoft }}>
      <Waypoints size={size * 0.6} color={c.link} strokeWidth={1.9} />
    </View>
  )
}
