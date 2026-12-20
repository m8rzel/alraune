// Artefakt als Vollbild-Modal wie in der Claude-iOS-App: X links, rechts eine Pille aus Teilen und „…“.
// Den Inhalt liefert die Schnittstelle noch nicht – deshalb Vorschaufläche als Platzhalter und ein dezenter Hinweis.
import { useState } from 'react'
import { Share, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { Ellipsis, Share as ShareIcon } from 'lucide-react-native'
import type { Artifact, Project } from '@/api/contract'
import { ArtifactThumb, KIND_LABEL } from '@/components/ArtifactThumb'
import { FloatPill, Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetInfo, SheetList } from '@/components/Sheet'
import { Display, Loading, Notice, Txt } from '@/components/ui'
import { relTime } from '@/lib/format'
import { useMacData } from '@/state/data'
import { useTheme } from '@/theme'

export default function ArtifactScreen() {
  const { c } = useTheme()
  const { id, mac, project } = useLocalSearchParams<{ id: string; mac: string; project: string }>()
  const [sheet, setSheet] = useState(false)
  const list = useMacData<Artifact[]>(mac, `artifacts:${project}`, (t) => t.call('artifacts.list', project), () => false)
  const projects = useMacData<Project[]>(mac, 'projects', (t) => t.call('projects.list'), () => false)
  const a = list.data?.find((x) => x.id === id)
  const pName = projects.data?.find((p) => p.id === project)?.name

  const share = () => {
    if (!a) return
    void Share.share({ title: a.title, message: `${a.title} (${KIND_LABEL[a.kind]}, Version ${a.version}${pName ? `, Projekt ${pName}` : ''}) – in Alraune auf dem Mac öffnen.` }).catch(() => {})
  }
  const close = () => (router.canGoBack() ? router.back() : router.replace('/library'))

  return (
    <Screen
      gap={14}
      header={
        <Header
          nav="close"
          onNav={close}
          right={
            <FloatPill
              items={[
                { label: 'Teilen', onPress: share, icon: <ShareIcon size={18} color={c.ink} strokeWidth={1.9} /> },
                { label: 'Mehr', onPress: () => setSheet(true), icon: <Ellipsis size={19} color={c.ink} strokeWidth={1.9} /> },
              ]}
            />
          }
        />
      }
    >
      {list.loading && !a ? <Loading /> : null}
      {list.error ? <Notice tone="error" text={list.error} /> : null}
      {a ? (
        <>
          <View style={{ paddingTop: 8, gap: 4 }}>
            <Display size={26}>{a.title}</Display>
            <Txt size={13.5} color={c.muted}>
              {[KIND_LABEL[a.kind], `Version ${a.version}`, pName, `vor ${relTime(a.createdAt)}`].filter(Boolean).join(' · ')}
            </Txt>
          </View>
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: c.line, padding: 8 }}>
            <ArtifactThumb kind={a.kind} height={360} />
          </View>
          <Txt size={13} color={c.muted} style={{ textAlign: 'center' }}>
            Die Vorschau kommt später. Öffne das Artefakt solange in Alraune auf dem Mac.
          </Txt>
        </>
      ) : !list.loading ? (
        <Notice tone="warn" text="Artefakt nicht gefunden." />
      ) : null}

      <BottomSheet visible={sheet} onClose={() => setSheet(false)} title={a?.title}>
        {a ? (
          <SheetInfo
            rows={[
              { label: 'Art', value: KIND_LABEL[a.kind] },
              { label: 'Version', value: String(a.version) },
              ...(pName ? [{ label: 'Projekt', value: pName }] : []),
            ]}
          />
        ) : null}
        <SheetList
          items={[
            { id: 'project', label: 'Projekt öffnen', disabledHint: pName ? undefined : 'unbekannt' },
            ...(a?.threadId ? [{ id: 'thread', label: 'Thread öffnen' }] : []),
            { id: 'versions', label: 'Versionen', disabledHint: 'kommt später' },
            { id: 'comments', label: 'Kommentare', disabledHint: 'kommt später' },
            { id: 'edit', label: 'Ändern lassen', disabledHint: 'kommt später' },
          ]}
          onSelect={(k) => {
            setSheet(false)
            // dismissTo schließt das Modal und springt zu einem schon offenen Screen zurück, statt ihn doppelt zu stapeln
            if (k === 'project') router.dismissTo({ pathname: '/project/[id]', params: { id: project, mac } })
            if (k === 'thread' && a?.threadId) router.dismissTo({ pathname: '/thread/[id]', params: { id: a.threadId, mac } })
          }}
        />
      </BottomSheet>
    </Screen>
  )
}
