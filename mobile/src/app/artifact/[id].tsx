// Artefakt (Artifact.dc.html): Kopf mit Version und Projekt. Den Inhalt liefert die Schnittstelle noch nicht –
// deshalb Vorschau-Platzhalter und die Werkzeugleiste deaktiviert („kommt später“).
import { Text, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Clock, Maximize2, MessageSquare, WandSparkles, X } from 'lucide-react-native'
import type { Artifact, Project } from '@/api/contract'
import { ArtifactThumb, KIND_LABEL } from '@/components/ArtifactThumb'
import { Screen, TopBar } from '@/components/Screen'
import { Display, IconButton, Loading, Notice, Txt } from '@/components/ui'
import { relTime } from '@/lib/format'
import { useMacData } from '@/state/data'
import { fonts, useTheme } from '@/theme'

export default function ArtifactScreen() {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const { id, mac, project } = useLocalSearchParams<{ id: string; mac: string; project: string }>()
  const list = useMacData<Artifact[]>(mac, `artifacts:${project}`, (t) => t.call('artifacts.list', project), () => false)
  const projects = useMacData<Project[]>(mac, 'projects', (t) => t.call('projects.list'), () => false)
  const a = list.data?.find((x) => x.id === id)
  const pName = projects.data?.find((p) => p.id === project)?.name

  const tools = [
    { label: 'Versionen', Icon: Clock },
    { label: 'Kommentare', Icon: MessageSquare },
    { label: 'Ändern', Icon: WandSparkles },
    { label: 'Ansehen', Icon: Maximize2 },
  ]

  return (
    <Screen
      bg={c.bg}
      top={
        <View style={{ borderBottomWidth: 1, borderBottomColor: c.line }}>
          <TopBar
            left={<IconButton label="Schließen" onPress={() => (router.canGoBack() ? router.back() : router.replace('/library'))} icon={<X size={22} color={c.ink} strokeWidth={1.8} />} />}
            title={a?.title ?? 'Artefakt'}
            subtitle={a ? `Version ${a.version} · ${KIND_LABEL[a.kind]}${pName ? ` · ${pName}` : ''}` : undefined}
          />
        </View>
      }
      footer={
        <View style={{ flexDirection: 'row', justifyContent: 'space-around', paddingTop: 10, paddingHorizontal: 12, paddingBottom: insets.bottom + 8, borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.bg }}>
          {tools.map(({ label, Icon }) => (
            <View key={label} accessible accessibilityLabel={`${label}, kommt später`} accessibilityState={{ disabled: true }} style={{ width: 72, height: 48, alignItems: 'center', justifyContent: 'center', gap: 2, opacity: 0.45 }}>
              <Icon size={20} color={c.muted} strokeWidth={1.8} />
              <Text style={{ fontFamily: fonts.medium, fontSize: 11, color: c.muted }}>{label}</Text>
            </View>
          ))}
        </View>
      }
    >
      {list.loading && !a ? <Loading /> : null}
      {list.error ? <Notice tone="error" text={list.error} /> : null}
      {a ? (
        <>
          <Display size={24}>{a.title}</Display>
          <ArtifactThumb kind={a.kind} height={190} />
          <Txt size={13} color={c.muted}>{`Erstellt vor ${relTime(a.createdAt)}${a.threadId ? ' in einem Thread' : ''}.`}</Txt>
          <Notice text="Vorschau kommt später – der Mac liefert den Inhalt von Artefakten noch nicht an die App. Öffne es solange in Alraune auf dem Mac." />
        </>
      ) : !list.loading ? (
        <Notice tone="warn" text="Artefakt nicht gefunden." />
      ) : null}
    </Screen>
  )
}
