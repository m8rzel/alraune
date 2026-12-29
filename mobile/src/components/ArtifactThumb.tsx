// Preview image per artifact kind (Library.dc.html) or the thumbnail from the Mac, and the large preview card for chat
// and library.
import type { ReactNode } from 'react'
import { Image, Pressable, View } from 'react-native'
import { File, FileText, Image as ImageIcon, Link } from 'lucide-react-native'
import type { Artifact } from '@/api/contract'
import { useArtifactThumb } from '@/lib/thumbs'
import { useTheme } from '@/theme'
import { Txt } from './ui'
import { t } from '@/i18n'

/** English source text; show through kindLabel(). */
export const KIND_LABEL: Record<Artifact['kind'], string> = { html: 'Artifact', markdown: 'Document', image: 'Image', file: 'File', link: 'Link' }

export const kindLabel = (kind: Artifact['kind']) => t(KIND_LABEL[kind])

/** With `uri` (data URL of the thumbnail) the real image, otherwise the icon per kind. */
export function ArtifactThumb({ kind, height = 96, uri }: { kind: Artifact['kind']; height?: number; uri?: string | null }) {
  const { c } = useTheme()
  const box = { height, borderRadius: 14, backgroundColor: c.raised2, overflow: 'hidden' as const, padding: 14 }
  if (uri)
    return (
      <View style={{ height, borderRadius: 14, backgroundColor: c.raised2, overflow: 'hidden' }}>
        <Image source={{ uri }} resizeMode="cover" accessibilityIgnoresInvertColors style={{ width: '100%', height: '100%' }} />
      </View>
    )
  if (kind === 'html')
    return (
      <View style={[box, { flexDirection: 'row', alignItems: 'flex-end', gap: 5 }]}>
        {[0.4, 0.7, 0.55, 0.9].map((h, i) => (
          <View key={i} style={{ flex: 1, height: `${h * 100}%`, backgroundColor: c.accent, borderRadius: 3 }} />
        ))}
      </View>
    )
  if (kind === 'markdown')
    return (
      <View style={[box, { gap: 6 }]}>
        <View style={{ height: 8, width: '60%', backgroundColor: c.ink, borderRadius: 2 }} />
        {[1, 1, 0.8].map((w, i) => (
          <View key={i} style={{ height: 5, width: `${w * 100}%`, backgroundColor: c.line2, borderRadius: 2 }} />
        ))}
      </View>
    )
  const Icon = kind === 'image' ? ImageIcon : kind === 'link' ? Link : kind === 'file' ? File : FileText
  return (
    <View style={[box, { alignItems: 'center', justifyContent: 'center' }]}>
      <Icon size={26} color={c.muted} strokeWidth={1.8} />
    </View>
  )
}

/**
 * Large preview card like in the Claude iOS app: preview area at the top, below it the title in bold and the type in grey.
 * With macId and artifactId it loads the thumbnail from the Mac (cached). Without onPress display only.
 */
export function ArtifactCard({
  title,
  kind,
  meta,
  icon,
  onPress,
  previewHeight = 150,
  macId,
  artifactId,
  version,
}: {
  title: string
  kind: Artifact['kind']
  meta?: string | null
  /** In front of title and meta, e.g. the project's icon. */
  icon?: ReactNode
  onPress?: () => void
  previewHeight?: number
  macId?: string
  artifactId?: string
  version?: number
}) {
  const { c } = useTheme()
  const thumb = useArtifactThumb(macId, artifactId, version)
  const body = (
    <>
      <View style={{ padding: 8, paddingBottom: 0 }}>
        <ArtifactThumb kind={kind} height={previewHeight} uri={thumb} />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12 }}>
        {icon}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt size={15} weight="semibold" lines={1}>
            {title}
          </Txt>
          <Txt size={13} color={c.muted} lines={1}>
            {meta ? `${kindLabel(kind)} · ${meta}` : kindLabel(kind)}
          </Txt>
        </View>
      </View>
    </>
  )
  const base = { borderRadius: 20, borderWidth: 1, borderColor: c.line, backgroundColor: c.pop, overflow: 'hidden' as const }
  if (!onPress) return <View style={base}>{body}</View>
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={t('{title}, {kind}, open', { title, kind: kindLabel(kind) })} style={({ pressed }) => [base, { opacity: pressed ? 0.75 : 1 }]}>
      {body}
    </Pressable>
  )
}
