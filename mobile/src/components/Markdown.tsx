// Markdown of agent messages, rendered natively like on the Mac (react-markdown + GFM there): headings,
// paragraphs, bold/italic/strikethrough, inline code, code blocks, lists (also nested and task lists),
// quotes, tables, links and rules. Parsing with marked's lexer (pure JS), drawing with RN text and views.
import { memo, useMemo, type ReactNode } from 'react'
import { Linking, ScrollView, Text, View, type TextStyle } from 'react-native'
import { Lexer, type Token, type Tokens } from 'marked'
import { fonts, useTheme, type Palette } from '@/theme'

const BASE = 16
const LINE = 24

/** onLink: internal links (leitstand://artifact/…, leitstand://thread/…) open in the app. */
type OnLink = (href: string) => void

export const Markdown = memo(function Markdown({ text, onLink }: { text: string; onLink?: OnLink }) {
  const { c } = useTheme()
  const tokens = useMemo(() => {
    try {
      return new Lexer({ gfm: true }).lex(text)
    } catch {
      return null
    }
  }, [text])
  if (!tokens) return <Text style={{ fontFamily: fonts.regular, fontSize: BASE, lineHeight: LINE, color: c.ink }}>{text}</Text>
  return <View style={{ gap: 12 }}>{blocks(tokens, c, 'b', onLink)}</View>
})

function blocks(tokens: Token[], c: Palette, key: string, onLink?: OnLink): ReactNode[] {
  const out: ReactNode[] = []
  tokens.forEach((tk, i) => {
    const node = block(tk, c, `${key}.${i}`, onLink)
    if (node !== null) out.push(node)
  })
  return out
}

const text = (c: Palette, extra?: TextStyle): TextStyle => ({ fontFamily: fonts.regular, fontSize: BASE, lineHeight: LINE, color: c.ink, ...extra })

function block(tk: Token, c: Palette, key: string, onLink?: OnLink): ReactNode {
  switch (tk.type) {
    case 'space':
      return null
    case 'heading': {
      const t = tk as Tokens.Heading
      const size = t.depth === 1 ? 21 : t.depth === 2 ? 19 : t.depth === 3 ? 17 : BASE
      return (
        <Text key={key} accessibilityRole="header" style={text(c, { fontFamily: fonts.semibold, fontSize: size, lineHeight: Math.round(size * 1.35), marginTop: 4 })}>
          {inline(t.tokens, c, key, onLink)}
        </Text>
      )
    }
    case 'paragraph':
      return (
        <Text key={key} style={text(c)}>
          {inline((tk as Tokens.Paragraph).tokens, c, key, onLink)}
        </Text>
      )
    case 'text': {
      const t = tk as Tokens.Text
      return (
        <Text key={key} style={text(c)}>
          {t.tokens ? inline(t.tokens, c, key, onLink) : t.text}
        </Text>
      )
    }
    case 'code': {
      const t = tk as Tokens.Code
      return (
        <View key={key} style={{ borderRadius: 12, backgroundColor: c.raised, borderWidth: 1, borderColor: c.line }}>
          {t.lang ? <Text style={{ fontFamily: fonts.mono, fontSize: 11.5, color: c.muted, paddingHorizontal: 12, paddingTop: 8 }}>{t.lang}</Text> : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ padding: 12, paddingTop: t.lang ? 6 : 12 }}>
            <Text style={{ fontFamily: fonts.mono, fontSize: 13.5, lineHeight: 20, color: c.ink }}>
              {t.text}
            </Text>
          </ScrollView>
        </View>
      )
    }
    case 'blockquote':
      return (
        <View key={key} style={{ borderLeftWidth: 3, borderLeftColor: c.line2, paddingLeft: 12, gap: 8 }}>
          {blocks((tk as Tokens.Blockquote).tokens, c, key, onLink)}
        </View>
      )
    case 'list':
      return list(tk as Tokens.List, c, key, onLink)
    case 'hr':
      return <View key={key} style={{ height: 1, backgroundColor: c.line, marginVertical: 4 }} />
    case 'table':
      return table(tk as Tokens.Table, c, key, onLink)
    case 'html':
      return (
        <Text key={key} style={text(c, { color: c.muted })}>
          {(tk as Tokens.HTML).text.trim()}
        </Text>
      )
    default: {
      const raw = (tk as { raw?: string }).raw?.trim()
      return raw ? (
        <Text key={key} style={text(c)}>
          {raw}
        </Text>
      ) : null
    }
  }
}

function list(t: Tokens.List, c: Palette, key: string, onLink?: OnLink): ReactNode {
  const start = typeof t.start === 'number' ? t.start : 1
  return (
    <View key={key} style={{ gap: 6 }}>
      {t.items.map((item, i) => {
        const marker = item.task ? (item.checked ? '☑' : '☐') : t.ordered ? `${start + i}.` : '•'
        return (
          <View key={`${key}.${i}`} style={{ flexDirection: 'row', gap: 8 }}>
            <Text style={text(c, { minWidth: t.ordered ? 22 : 12, textAlign: t.ordered ? 'right' : 'left', color: t.ordered ? c.muted : c.ink })}>{marker}</Text>
            <View style={{ flex: 1, gap: 6 }}>{blocks(item.tokens.filter((x) => x.type !== 'checkbox'), c, `${key}.${i}`, onLink)}</View>
          </View>
        )
      })}
    </View>
  )
}

function table(t: Tokens.Table, c: Palette, key: string, onLink?: OnLink): ReactNode {
  // One width per column (from the longest cell), so that the columns of all rows line up
  const widths = t.header.map((h, j) => {
    const longest = Math.max(h.text.length * 1.1, ...t.rows.map((r) => r[j]?.text.length ?? 0))
    return Math.round(Math.min(260, Math.max(90, longest * 7.6 + 22)))
  })
  const cell = (cl: Tokens.TableCell, head: boolean, j: number, k: string) => (
    <View key={k} style={{ width: widths[j] ?? 120, paddingVertical: 8, paddingHorizontal: 10, borderLeftWidth: j ? 1 : 0, borderColor: c.line }}>
      <Text style={text(c, { fontSize: 14, lineHeight: 20, fontFamily: head ? fonts.semibold : fonts.regular, textAlign: cl.align ?? 'left' })}>{inline(cl.tokens, c, k, onLink)}</Text>
    </View>
  )
  return (
    <ScrollView key={key} horizontal showsHorizontalScrollIndicator={false}>
      <View style={{ borderWidth: 1, borderColor: c.line, borderRadius: 10, overflow: 'hidden' }}>
        <View style={{ flexDirection: 'row', backgroundColor: c.raised }}>{t.header.map((h, j) => cell(h, true, j, `${key}.h${j}`))}</View>
        {t.rows.map((row, i) => (
          <View key={`${key}.r${i}`} style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: c.line }}>
            {row.map((cl, j) => cell(cl, false, j, `${key}.r${i}.${j}`))}
          </View>
        ))}
      </View>
    </ScrollView>
  )
}

function inline(tokens: Token[] | undefined, c: Palette, key: string, onLink?: OnLink): ReactNode[] {
  if (!tokens) return []
  return tokens.map((tk, i) => {
    const k = `${key}.i${i}`
    switch (tk.type) {
      case 'strong':
        return (
          <Text key={k} style={{ fontFamily: fonts.semibold }}>
            {inline((tk as Tokens.Strong).tokens, c, k, onLink)}
          </Text>
        )
      case 'em':
        return (
          <Text key={k} style={{ fontFamily: fonts.italic }}>
            {inline((tk as Tokens.Em).tokens, c, k, onLink)}
          </Text>
        )
      case 'del':
        return (
          <Text key={k} style={{ textDecorationLine: 'line-through' }}>
            {inline((tk as Tokens.Del).tokens, c, k, onLink)}
          </Text>
        )
      case 'codespan':
        return (
          <Text key={k} style={{ fontFamily: fonts.mono, fontSize: 14, backgroundColor: c.raised2 }}>
            {` ${(tk as Tokens.Codespan).text} `}
          </Text>
        )
      case 'link': {
        const t = tk as Tokens.Link
        const href = t.href
        // Internal links only in the form the Mac writes them; anything else under leitstand:// stays plain text
        const internal = /^leitstand:\/\/(artifact|thread)\/[A-Za-z0-9_-]{1,80}(\?[^\s]*)?$/.test(href)
        const press = internal ? (onLink ? () => onLink(href) : undefined) : /^(https?:|mailto:)/i.test(href) ? () => void Linking.openURL(href).catch(() => {}) : undefined
        // Paths and other targets that cannot be opened here: plain text, not a dead link
        if (!press) return <Text key={k}>{inline(t.tokens, c, k, onLink)}</Text>
        return (
          <Text key={k} accessibilityRole="link" style={{ color: c.accent, textDecorationLine: internal ? 'none' : 'underline' }} onPress={press}>
            {inline(t.tokens, c, k, onLink)}
          </Text>
        )
      }
      case 'image': {
        const t = tk as Tokens.Image
        return (
          <Text key={k} style={{ color: c.muted }}>
            {t.text || t.href}
          </Text>
        )
      }
      case 'br':
        return '\n'
      case 'escape':
        return (tk as Tokens.Escape).text
      case 'text': {
        const t = tk as Tokens.Text
        return t.tokens ? <Text key={k}>{inline(t.tokens, c, k, onLink)}</Text> : decode(t.text)
      }
      case 'html':
        return (tk as Tokens.HTML).text
      default:
        return (tk as { raw?: string }).raw ?? ''
    }
  })
}

/** marked escapes &, <, > and quotes in text; RN shows them literally. */
function decode(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e] ?? _)
}
