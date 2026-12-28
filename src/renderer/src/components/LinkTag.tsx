// A web address as a small tag: icon and short name, the full address on hover. Used in the input field (LinkField, plain DOM)
// and in your own messages (here, clickable).
import { BRAND_ICONS } from '../lib/brand-icons'
import { isMention, linkLook, linkSegments, type LinkIcon } from '../lib/links'
import { parsePullRequestUrl } from '@shared/pull-requests'
import { usePullRequestLook } from './PullRequestLink'
import avatar from './runa/img/avatar.webp'

export const LINK_TAG_CLASS =
  'mx-px max-w-full rounded-md border border-line2 bg-raised px-1.5 align-bottom text-[0.9em] leading-[1.45] font-medium text-ink no-underline'

/** Static SVG from the app itself, never from the address. */
export function linkIconSvg(icon: LinkIcon): string {
  const open = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" aria-hidden="true" style="display:inline-block;vertical-align:-0.13em;margin-right:0.3em"'
  if (icon !== 'web') return `${open} fill="currentColor"${icon === 'claude' ? ` color="${BRAND_ICONS.claude.hex}"` : ''}>${BRAND_ICONS[icon].inner}</svg>`
  return `${open} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>`
}

/** "@Runa" as a tag: her picture and name. */
export const MENTION_TAG_CLASS = LINK_TAG_CLASS.replace('border-line2 bg-raised', 'border-transparent bg-runa').replace('text-ink', 'text-runa-ink')
export const MENTION_LABEL = 'Runa'
export const mentionIcon = `<img src="${avatar}" alt="" draggable="false" style="display:inline-block;max-width:none;width:1.25em;height:1.5em;object-fit:contain;vertical-align:-0.35em;margin:-0.15em 0.2em -0.15em 0">`

function MentionTag({ text }: { text: string }) {
  return (
    <>
      <span aria-hidden className="text-[0px]">{text}</span>
      <span aria-label={text} data-testid="mention-tag" className={`${MENTION_TAG_CLASS} inline-block select-none`}>
        <span dangerouslySetInnerHTML={{ __html: mentionIcon }} />
        {MENTION_LABEL}
      </span>
    </>
  )
}

function LinkTag({ url }: { url: string }) {
  const look = linkLook(url)
  const pr = usePullRequestLook(parsePullRequestUrl(url))
  return (
    <>
      {/* Without size, but part of a selection: copying or quoting the message yields the full address, not the short name */}
      <span aria-hidden className="text-[0px]">{url}</span>
      <a href={url} target="_blank" rel="noreferrer" title={pr?.title ?? url} aria-label={url} className={`${LINK_TAG_CLASS} inline-block truncate select-none hover:bg-hover`}>
        {pr ? pr.icon : <span dangerouslySetInnerHTML={{ __html: linkIconSvg(look.icon) }} />}
        {look.label}
      </a>
    </>
  )
}

/** Plain text with its web addresses (and "@Runa") as tags. */
export function LinkedText({ text, mentions }: { text: string; mentions?: boolean }) {
  return <>{linkSegments(text, undefined, mentions).map((s, i) => (s.kind !== 'link' ? s.text : isMention(s.text) ? <MentionTag key={i} text={s.text} /> : <LinkTag key={i} url={s.text} />))}</>
}
