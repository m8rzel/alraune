// Vorschaubild je Artefakt-Art (Library.dc.html), solange die Schnittstelle keinen Inhalt liefert.
import { View } from 'react-native'
import { File, FileText, Image as ImageIcon, Link } from 'lucide-react-native'
import type { Artifact } from '@/api/contract'
import { useTheme } from '@/theme'

export const KIND_LABEL: Record<Artifact['kind'], string> = { html: 'Artefakt', markdown: 'Dokument', image: 'Bild', file: 'Datei', link: 'Link' }

export function ArtifactThumb({ kind, height = 96 }: { kind: Artifact['kind']; height?: number }) {
  const { c } = useTheme()
  const box = { height, borderRadius: 10, backgroundColor: c.raised2, overflow: 'hidden' as const, padding: 14 }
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
