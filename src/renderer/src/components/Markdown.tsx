import { Check, Copy } from 'lucide-react'
import { t } from '@shared/i18n'
import { isValidElement, memo, useMemo, useState, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { cx } from '../lib/format'
import { ARTIFACT_LINK_PREFIX, parseArtifactLink } from '@shared/artifact-links'
import { parseThreadLink, remarkThreadTitles, THREAD_LINK_PREFIX, type ThreadRef } from '@shared/thread-links'
import { parsePullRequestUrl } from '@shared/pull-requests'
import { PullRequestLink } from './PullRequestLink'
import { ThreadAnchor } from './ThreadAnchor'
import { remarkArtifactTitles, useArtifactLinks, useLinkedBoards } from '../lib/artifactLinks'
import { FileMark } from './ResultFiles'

/** Plain text of a React node (for the copy button on the code block). */
function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}

/** Code block like claude.ai: header with language and copy, below it the highlighted code. */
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
        <button type="button" onClick={copy} aria-label={t('Copy code')}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? t('Copied') : t('Copy')}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  )
}

/** Reference to an artifact: opens in the app; without a project environment (e.g. home page) only as text. */
function ArtifactAnchor({ href, children }: { href: string; children?: ReactNode }) {
  const links = useArtifactLinks()
  const target = parseArtifactLink(href)
  if (!target || !links) return <span className="md-artifact-link">{children}</span>
  return (
    <a
      href="#"
      className="md-artifact-link"
      onClick={(e) => {
        e.preventDefault()
        links.open(target.artifactId, target.boardId)
      }}
    >
      {children}
    </a>
  )
}

/** Address on the web. Pull requests show their state; a bare address becomes "PR 12". */
function WebAnchor({ href, children }: { href?: string; children?: ReactNode }) {
  const pr = parsePullRequestUrl(href)
  if (href && pr) return <PullRequestLink href={href} pr={pr}>{textOf(children) === href ? undefined : children}</PullRequestLink>
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
}

function safeDecode(s: string): string {
  try {
    return decodeURI(s)
  } catch {
    return s
  }
}

/** Let artifact and thread links (leitstand://artifact/…, leitstand://thread/…) through, sanitize everything else as usual (javascript: and the like are dropped). */
const urlTransform = (url: string) => (url.startsWith(ARTIFACT_LINK_PREFIX) || url.startsWith(THREAD_LINK_PREFIX) ? url : defaultUrlTransform(url))

const components: Components = {
  // Links open externally (the main process forwards http(s) to the default browser); artifact references in the app
  // Relative or absolute file paths as a link: file chip if the chat knows the file
  a: ({ href, children }) =>
    href?.startsWith(ARTIFACT_LINK_PREFIX) ? (
      <ArtifactAnchor href={href}>{children}</ArtifactAnchor>
    ) : href?.startsWith(THREAD_LINK_PREFIX) ? (
      <ThreadAnchor threadId={parseThreadLink(href)}>{children}</ThreadAnchor>
    ) : (
      <FileMark
        raw={href && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('#') ? safeDecode(href) : ''}
        fallback={<WebAnchor href={href}>{children}</WebAnchor>}
      >
        {children}
      </FileMark>
    ),
  // Inline code with a file path (`renders/a.png`): file chip; code blocks (with a language or multi-line) stay code
  code: ({ className, children }) => {
    const raw = typeof children === 'string' && !className && !children.includes('\n') ? children : ''
    const plain = <code className={className}>{children}</code>
    return raw ? (
      <FileMark raw={raw} fallback={plain}>
        {children}
      </FileMark>
    ) : (
      plain
    )
  },
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  // Wide tables scroll horizontally instead of blowing up the column
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
  img: ({ src, alt }) => <img src={typeof src === 'string' ? src : undefined} alt={alt ?? ''} loading="lazy" />
}

const remarkPlugins = [remarkGfm]
// Only highlight languages that are marked (detect off): don't guess half-finished blocks while streaming
const rehypePlugins: Parameters<typeof ReactMarkdown>[0]['rehypePlugins'] = [[rehypeHighlight, { detect: false }]]

/**
 * Markdown in chat style (history, coordinator, docs, memory, artifacts).
 * linkTitles: make the project's mentioned artifact titles clickable (only for replies, not for user text).
 */
export const Markdown = memo(function Markdown({ text, className, linkTitles, threads }: { text: string; className?: string; linkTitles?: boolean; threads?: ThreadRef[] }) {
  const links = useArtifactLinks()
  const boards = useLinkedBoards(text, !!linkTitles && !!links)
  const titles = useMemo(() => (linkTitles && links ? [...links.titles, ...boards] : undefined), [linkTitles, links, boards])
  const plugins = useMemo(
    () => [...remarkPlugins, ...(threads?.length ? [[remarkThreadTitles, { threads }] as never] : []), ...(titles?.length ? [[remarkArtifactTitles, { titles }] as never] : [])],
    [titles, threads]
  )
  return (
    <div className={cx('md', className)}>
      <ReactMarkdown remarkPlugins={plugins} rehypePlugins={rehypePlugins} components={components} urlTransform={urlTransform}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
