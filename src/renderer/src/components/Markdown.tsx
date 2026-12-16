import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { cx } from '../lib/format'

/** Markdown im Chat-Stil; Links öffnen extern (der Hauptprozess leitet http(s) an den Browser). */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cx('md', className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          )
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}
