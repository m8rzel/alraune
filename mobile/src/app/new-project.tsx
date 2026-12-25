// New project as a sheet: pick the Mac, open a folder there or create a new one, name the project.
// The Mac decides which folders it shows (src/main/projects/folders.ts on the desktop).
import { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, TextInput, View, type ScrollViewInstance } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { CornerLeftUp, Folder, FolderCheck, FolderPlus } from 'lucide-react-native'
import type { FolderListing } from '@/api/contract'
import { errorText, RemoteCallError } from '@/api/transport'
import { FormSheet } from '@/components/FormSheet'
import { SheetPage } from '@/components/SheetPage'
import { Button, Chip, Group, Label, Loading, Notice, Row, Txt } from '@/components/ui'
import { afterSheet } from '@/lib/afterSheet'
import { useRemote } from '@/state/remote'
import { fonts, useTheme } from '@/theme'
import { t, tn } from '@/i18n'

/** An older Alraune refuses channels it does not know with 403; everything else is the Mac's own message. */
const reason = (err: unknown): string =>
  err instanceof RemoteCallError && err.status === 403 ? t('Alraune on this Mac is too old for this. Update it there, then try again.') : errorText(err)

export default function NewProject() {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const params = useLocalSearchParams<{ mac?: string }>()
  const { conns } = useRemote()
  const [macId, setMacId] = useState<string | undefined>(params.mac ?? conns.find((x) => x.state === 'online')?.mac.id ?? conns[0]?.mac.id)
  const tp = conns.find((x) => x.mac.id === macId)?.transport

  const [listing, setListing] = useState<FolderListing | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  /** The folder that failed to open, for "Try again". */
  const wanted = useRef<string | null>(null)
  const request = useRef(0)
  const scroll = useRef<ScrollViewInstance>(null)

  const [form, setForm] = useState<'folder' | 'project' | null>(null)
  const [text, setText] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const open = useCallback(
    async (path: string | null) => {
      if (!tp) return
      const mine = ++request.current
      wanted.current = path
      setLoading(true)
      setError(null)
      try {
        const next = await tp.call('projects.folders', path)
        if (mine !== request.current) return
        setListing(next)
        scroll.current?.scrollTo({ y: 0, animated: false })
      } catch (err) {
        if (mine === request.current) setError(reason(err))
      } finally {
        if (mine === request.current) setLoading(false)
      }
    },
    [tp]
  )

  // Another Mac has other folders
  useEffect(() => {
    const id = setTimeout(() => void open(null), 0)
    return () => clearTimeout(id)
  }, [open])

  const pickMac = (id: string) => {
    if (id === macId) return
    request.current++
    setListing(null)
    setLoading(true)
    setMacId(id)
  }

  const show = (kind: 'folder' | 'project') => {
    setText(kind === 'project' ? (listing?.name ?? '') : '')
    setFormError(null)
    setForm(kind)
  }

  const submit = async () => {
    const name = text.trim()
    if (!tp || !listing || !name || busy) return
    setBusy(true)
    setFormError(null)
    try {
      if (form === 'folder') {
        const path = await tp.call('projects.makeFolder', listing.path, name)
        setForm(null)
        void open(path)
      } else {
        const p = await tp.call('projects.addFolder', { path: listing.path, name })
        setForm(null)
        afterSheet(() => router.replace({ pathname: '/project/[id]', params: { id: p.id, mac: macId } }))
      }
    } catch (err) {
      setFormError(reason(err))
    } finally {
      setBusy(false)
    }
  }

  const icon = (Icon: typeof Folder, color: string) => <Icon size={19} color={color} strokeWidth={1.8} />
  const canUse = !!listing && !loading && !error && listing.selectable && !listing.project

  return (
    <SheetPage title={t('New project')}>
      <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 16, gap: 16 }}>
        {conns.length > 1 ? (
          <View style={{ gap: 8 }}>
            <Label>{t('On which Mac?')}</Label>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              {conns.map((x) => (
                <Chip key={x.mac.id} variant={x.mac.id === macId ? 'on' : 'default'} onPress={() => pickMac(x.mac.id)}>
                  {x.state === 'offline' ? `${x.mac.name} · ${t('unreachable')}` : x.mac.name}
                </Chip>
              ))}
            </View>
          </View>
        ) : null}

        {error ? <Notice tone="error" text={error} action={t('Try again')} onAction={() => void open(wanted.current)} /> : null}
        {!listing && loading ? <Loading /> : null}

        {listing ? (
          <View style={{ gap: 8, opacity: loading ? 0.5 : 1 }}>
            <Label>{t('Working folder')}</Label>
            {listing.places.length > 1 ? (
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                {listing.places.map((p) => (
                  <Chip key={p.path} variant={p.path === listing.path ? 'on' : 'default'} onPress={() => void open(p.path)}>
                    {p.name}
                  </Chip>
                ))}
              </View>
            ) : null}
            <Txt size={13} color={c.muted} lines={2} style={{ fontFamily: fonts.mono, paddingHorizontal: 2 }}>
              {listing.path}
            </Txt>
            <Group>
              {listing.parent ? <Row first left={icon(CornerLeftUp, c.muted)} title={t('Up to the parent folder')} onPress={() => void open(listing.parent)} /> : null}
              <Row first={!listing.parent} left={icon(FolderPlus, c.link)} title={t('New folder here')} onPress={() => show('folder')} />
              {listing.folders.map((f) => (
                <Row
                  key={f.path}
                  left={icon(f.project ? FolderCheck : Folder, c.text2)}
                  title={f.name}
                  subtitle={f.project ? t('already a project') : null}
                  label={t('Open folder {name}', { name: f.name })}
                  chevron
                  onPress={() => void open(f.path)}
                />
              ))}
            </Group>
            {!listing.folders.length || listing.more ? (
              <Txt size={13} color={c.muted} style={{ paddingHorizontal: 2 }}>
                {listing.more ? tn(listing.more, '{count} more folder is not shown.', '{count} more folders are not shown.') : t('No folders in here.')}
              </Txt>
            ) : null}
          </View>
        ) : null}
      </ScrollView>

      {listing ? (
        <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 12, gap: 8 }}>
          {listing.project || !listing.selectable ? (
            <Txt size={13} color={c.muted} style={{ textAlign: 'center' }}>
              {listing.project ? t('This folder is already the project “{name}”.', { name: listing.project }) : t('Open a folder or create a new one.')}
            </Txt>
          ) : null}
          <Button title={t('Use “{name}”', { name: listing.name })} onPress={() => show('project')} disabled={!canUse} />
        </View>
      ) : null}

      <FormSheet
        visible={form !== null}
        onClose={() => (busy ? undefined : setForm(null))}
        title={form === 'folder' ? t('New folder') : t('New project')}
        footer={<Button title={form === 'folder' ? t('Create folder') : t('Create project')} onPress={() => void submit()} busy={busy} disabled={!text.trim()} />}
      >
        <TextInput
          value={text}
          onChangeText={setText}
          autoFocus
          maxLength={100}
          autoCorrect={false}
          placeholder={form === 'folder' ? t('Folder name') : t('Project name')}
          placeholderTextColor={c.muted}
          accessibilityLabel={form === 'folder' ? t('Folder name') : t('Project name')}
          returnKeyType="done"
          onSubmitEditing={() => void submit()}
          style={{ height: 48, borderWidth: 1, borderColor: c.line2, borderRadius: 14, paddingHorizontal: 14, fontFamily: fonts.regular, fontSize: 16, color: c.ink, backgroundColor: c.bg }}
        />
        <Txt size={13} color={c.muted} lines={2}>
          {form === 'folder' ? t('It is created in “{folder}”.', { folder: listing?.name ?? '' }) : (listing?.path ?? '')}
        </Txt>
        {formError ? <Notice tone="error" text={formError} /> : null}
      </FormSheet>
    </SheetPage>
  )
}
