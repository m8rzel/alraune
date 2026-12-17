import { Check, Copy } from 'lucide-react'
import { isValidElement, memo, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { cx } from '../lib/format'

/** Reiner Text eines React-Knotens (für den Kopieren-Knopf am Codeblock). */
function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}

/** Codeblock wie bei claude.ai: Kopfzeile mit Sprache und Kopieren, darunter der hervorgehobene Code. */
function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children : null
  const lang = /language-([\w+#-]+)/.exec(code?.props.className ?? '')?.[1] ?? ''
  const copy = () => {
    void navigator.clipboard.writeText(textOf(code?.props.children ?? children).replace(/\n$/, '')).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="md-code">
      <div className="md-code-head">
        <span>{lang || 'Code'}</span>
        <button type="button" onClick={copy} aria-label="Code kopieren">
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? 'Kopiert' : 'Kopieren'}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  )
}

const components: Components = {
  // Links öffnen extern (der Hauptprozess leitet http(s) an den Standardbrowser)
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  // Breite Tabellen scrollen quer statt die Spalte zu sprengen
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
  img: ({ src, alt }) => <img src={typeof src === 'string' ? src : undefined} alt={alt ?? ''} loading="lazy" />
}

const remarkPlugins = [remarkGfm]
// Nur ausgezeichnete Sprachen hervorheben (detect aus): halbfertige Blöcke beim Streamen nicht raten
const rehypePlugins: Parameters<typeof ReactMarkdown>[0]['rehypePlugins'] = [[rehypeHighlight, { detect: false }]]

/** Markdown im Chat-Stil (Verlauf, Koordinator, Docs, Memory, Artefakte). */
export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cx('md', className)}>
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
