// Text field of the composer that shows web addresses as tags within the text (a textarea can't do that). To the outside it
// behaves like a textarea: value/onChange carry plain text with the full addresses, positions count characters of that text.
//
// Plain typing, simple deleting and IME input are left to the browser; everything structural (tags, selections, paste, line break, undo) is applied to
// the text here and then drawn. The content is always flat: text nodes, tags and at most one closing <br>.
import { useImperativeHandle, useLayoutEffect, useRef, type AriaAttributes, type KeyboardEvent, type RefObject } from 'react'
import { cx } from '../../lib/format'
import { isMention, linkLook, linkSegments, type Segment, type TextLink } from '../../lib/links'
import { LINK_TAG_CLASS, linkIconSvg, MENTION_LABEL, MENTION_TAG_CLASS, mentionIcon } from '../LinkTag'

export interface LinkFieldHandle {
  /** Focus with the last cursor position (end, if there was none). */
  focus: () => void
  readonly focused: boolean
  readonly selectionStart: number
  readonly selectionEnd: number
  setSelectionRange: (start: number, end: number) => void
}

interface Range {
  start: number
  end: number
}
interface Snapshot extends Range {
  text: string
}

/** Typing in quick succession is undone in one step. */
const UNDO_GAP = 800
const UNDO_MAX = 200

const isTag = (n: Node): n is HTMLElement => n instanceof HTMLElement && n.dataset.link !== undefined
const isTail = (n: Node): boolean => n instanceof HTMLElement && n.dataset.tail !== undefined

function textOf(n: Node): string {
  if (n.nodeType === Node.TEXT_NODE) return (n as Text).data
  if (isTag(n)) return n.dataset.link!
  // Line breaks are "\n" in text nodes; a <br> is only ever a placeholder (ours or the browser's)
  if (n.nodeName === 'BR') return ''
  return [...n.childNodes].map(textOf).join('')
}

const readText = (el: HTMLElement): string => textOf(el)

/** DOM position → character position; inside a tag counts as behind it. */
function toOffset(el: HTMLElement, node: Node, offset: number): number {
  if (node === el) return [...el.childNodes].slice(0, offset).reduce((n, c) => n + textOf(c).length, 0)
  let top: Node = node
  while (top.parentNode && top.parentNode !== el) top = top.parentNode
  let before = 0
  for (let c = top.previousSibling; c; c = c.previousSibling) before += textOf(c).length
  if (node.nodeType === Node.TEXT_NODE && node === top) return before + offset
  return before + textOf(top).length
}

function toPoint(el: HTMLElement, pos: number): [Node, number] {
  let left = pos
  const kids = [...el.childNodes]
  for (let i = 0; i < kids.length; i++) {
    const len = textOf(kids[i]).length
    if (kids[i].nodeType === Node.TEXT_NODE && left <= len) return [kids[i], left]
    if (left === 0) return [el, i]
    if (left < len) return [el, i + 1]
    left -= len
  }
  const tail = kids.length > 0 && isTail(kids[kids.length - 1])
  return [el, tail ? kids.length - 1 : kids.length]
}

function readSelection(el: HTMLElement): Range | null {
  const s = window.getSelection()
  if (!s?.rangeCount) return null
  const r = s.getRangeAt(0)
  if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null
  const start = toOffset(el, r.startContainer, r.startOffset)
  return { start, end: r.collapsed ? start : Math.max(start, toOffset(el, r.endContainer, r.endOffset)) }
}

function makeTag(url: string): HTMLElement {
  const mention = isMention(url)
  const look = mention ? null : linkLook(url)
  const tag = document.createElement('span')
  tag.contentEditable = 'false'
  tag.dataset.link = url
  if (look) tag.title = url
  // inline-flex: the browser treats the tag as one unit, in an inline-block the cursor gets caught in the label
  tag.className = `${mention ? MENTION_TAG_CLASS : LINK_TAG_CLASS} inline-flex items-center`
  tag.innerHTML = look ? linkIconSvg(look.icon) : mentionIcon
  const label = document.createElement('span')
  label.className = 'truncate'
  label.textContent = look?.label ?? MENTION_LABEL
  tag.append(label)
  return tag
}

/** Brings the content to the given parts and only touches what differs (spelling marks and scroll position stay). */
function draw(el: HTMLElement, segments: Segment[]): void {
  const last = segments.at(-1)
  // Without a closing <br> the browser shows neither a last empty line nor the cursor behind a tag
  const tail = !!last && (last.kind === 'link' || last.text.endsWith('\n'))
  let node: ChildNode | null = el.firstChild
  const put = (fresh: Node): void => void el.insertBefore(fresh, node)
  for (const s of segments) {
    if (s.kind === 'link') {
      if (node && isTag(node) && node.dataset.link === s.text) node = node.nextSibling
      else {
        // A tag further back stays in place: remove what was in front of it
        const keep = [...el.childNodes].slice(node ? [...el.childNodes].indexOf(node) : el.childNodes.length).find((n) => isTag(n) && n.dataset.link === s.text)
        if (keep) {
          while (node && node !== keep) {
            const next: ChildNode | null = node.nextSibling
            node.remove()
            node = next
          }
          node = keep.nextSibling
        } else put(makeTag(s.text))
      }
    } else if (node?.nodeType === Node.TEXT_NODE) {
      const t = node as Text
      if (t.data !== s.text) {
        const max = Math.min(t.data.length, s.text.length)
        let a = 0
        while (a < max && t.data[a] === s.text[a]) a++
        let b = 0
        while (b < max - a && t.data[t.data.length - 1 - b] === s.text[s.text.length - 1 - b]) b++
        t.replaceData(a, t.data.length - a - b, s.text.slice(a, s.text.length - b))
      }
      node = node.nextSibling
    } else put(document.createTextNode(s.text))
  }
  if (tail) {
    if (node && isTail(node)) node = node.nextSibling
    else {
      const br = document.createElement('br')
      br.dataset.tail = ''
      put(br)
    }
  }
  while (node) {
    const next: ChildNode | null = node.nextSibling
    node.remove()
    node = next
  }
}

export function LinkField({
  ref: handle,
  value,
  mentions = false,
  onChange,
  onCaret,
  onFocus,
  onKeyDown,
  placeholder,
  disabled,
  className,
  ...aria
}: AriaAttributes & {
  ref?: RefObject<LinkFieldHandle | null>
  value: string
  /** Show "@Runa" as a tag. */
  mentions?: boolean
  onChange: (text: string) => void
  /** Cursor or selection moved. */
  onCaret?: (start: number) => void
  onFocus?: () => void
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void
  placeholder: string
  disabled?: boolean
  className?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const text = useRef('')
  const sel = useRef<Range | null>(null)
  const undo = useRef<{ past: Snapshot[]; future: Snapshot[]; at: number; kind: string }>({ past: [], future: [], at: 0, kind: '' })
  const cb = useRef({ onChange, onCaret })
  cb.current = { onChange, onCaret }
  const tagged = useRef((text: string, raw?: (l: TextLink) => boolean): Segment[] => linkSegments(text, raw, mentions)).current

  const select = (start: number, end: number): void => {
    const el = root.current
    if (!el) return
    const max = text.current.length
    sel.current = { start: Math.min(start, max), end: Math.min(end, max) }
    if (document.activeElement !== el) return
    window.getSelection()?.setBaseAndExtent(...toPoint(el, sel.current.start), ...toPoint(el, sel.current.end))
  }

  useImperativeHandle(
    handle,
    () => ({
      focus: () => {
        const at = sel.current ?? { start: text.current.length, end: text.current.length }
        root.current?.focus()
        select(at.start, at.end)
      },
      get focused() {
        return !!root.current && document.activeElement === root.current
      },
      get selectionStart() {
        return sel.current?.start ?? text.current.length
      },
      get selectionEnd() {
        return sel.current?.end ?? text.current.length
      },
      setSelectionRange: select
    }),
    []
  )

  // Text set from outside (sent, draft, quote, dictation): draw it, cursor to the end like in a textarea
  useLayoutEffect(() => {
    const el = root.current
    if (!el || value === text.current) return
    text.current = value
    undo.current = { past: [], future: [], at: 0, kind: '' }
    draw(el, tagged(value))
    select(value.length, value.length)
  }, [value])

  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    let composing = false

    const current = (): Range => readSelection(el) ?? sel.current ?? { start: text.current.length, end: text.current.length }

    /** Remember the state before a change. */
    const remember = (kind: string, at: Range): void => {
      const u = undo.current
      const now = Date.now()
      const joined = kind === u.kind && kind !== 'edit' && now - u.at < UNDO_GAP
      if (!joined) u.past = [...u.past, { text: text.current, ...at }].slice(-UNDO_MAX)
      u.future = []
      u.kind = kind
      u.at = now
    }

    /** An address at the cursor stays text while it is being typed; an existing tag stays a tag. */
    const segmentsWhileTyping = (next: string, caret: number): Segment[] => {
      const tags = new Set([...el.childNodes].filter(isTag).map((n) => n.dataset.link))
      return tagged(next, (l) => l.start < caret && caret <= l.end && !tags.has(l.url))
    }

    const show = (next: string, at: Range, segments: Segment[]): void => {
      text.current = next
      draw(el, segments)
      select(at.start, at.end)
      // The browser only scrolls along on its own input
      if (el.scrollHeight > el.clientHeight) {
        const r = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0).getClientRects()[0] : undefined
        const box = el.getBoundingClientRect()
        if (r && r.bottom > box.bottom) el.scrollTop += r.bottom - box.bottom
        else if (r && r.top < box.top) el.scrollTop -= box.top - r.top
        else if (!r && at.end === next.length) el.scrollTop = el.scrollHeight
      }
      cb.current.onChange(next)
      cb.current.onCaret?.(at.start)
    }

    const replace = (range: Range, insert: string, kind: 'edit' | 'delete'): void => {
      if (range.start === range.end && !insert) return
      remember(kind, current())
      const next = text.current.slice(0, range.start) + insert + text.current.slice(range.end)
      const caret = range.start + insert.length
      show(next, { start: caret, end: caret }, kind === 'edit' ? tagged(next) : segmentsWhileTyping(next, caret))
    }

    const step = (from: Snapshot[], to: Snapshot[]): void => {
      const s = from.pop()
      if (!s) return
      to.push({ text: text.current, ...current() })
      undo.current.kind = ''
      show(s.text, s, tagged(s.text))
    }
    const undoStep = (): void => step(undo.current.past, undo.current.future)
    const redoStep = (): void => step(undo.current.future, undo.current.past)

    const deleteRange = (type: string): Range => {
      const at = current()
      if (at.start !== at.end) return at
      // Directly at a tag: the whole tag
      let pos = 0
      for (const n of el.childNodes) {
        const end = pos + textOf(n).length
        if (isTag(n) && (type.endsWith('Backward') ? end : pos) === at.start) return { start: pos, end }
        pos = end
      }
      return at
    }

    const onBeforeInput = (e: InputEvent): void => {
      const type = e.inputType
      if (composing || e.isComposing) return
      if (type === 'historyUndo' || type === 'historyRedo') {
        e.preventDefault()
        if (type === 'historyUndo') undoStep()
        else redoStep()
        return
      }
      const targets = e.getTargetRanges()
      const target = targets.length ? { start: toOffset(el, targets[0].startContainer, targets[0].startOffset), end: toOffset(el, targets[0].endContainer, targets[0].endOffset) } : null
      if (type.startsWith('delete')) {
        const own = deleteRange(type)
        const range = own.start !== own.end || !target ? own : target
        // Without a range from the browser (single character, word): let it delete, onInput takes over the result
        if (range.start === range.end) remember('delete', own)
        else {
          e.preventDefault()
          replace(range, '', 'delete')
        }
        return
      }
      if (type === 'insertLineBreak' || type === 'insertParagraph') {
        e.preventDefault()
        replace(current(), '\n', 'edit')
        return
      }
      if (type === 'insertText') {
        // Several lines at once (system dictation, text snippets): the browser would break them with <br>
        if (e.data && /[\r\n]/.test(e.data)) {
          e.preventDefault()
          replace(current(), e.data.replace(/\r\n?/g, '\n'), 'edit')
          return
        }
        remember('type', current())
        return
      }
      if (type === 'insertFromPaste' || type === 'insertReplacementText' || type === 'insertFromYank' || type === 'insertFromDrop') {
        e.preventDefault()
        const data = (e.dataTransfer?.getData('text/plain') || e.data || '').replace(/\r\n?/g, '\n')
        replace(type === 'insertReplacementText' && target ? target : current(), data, 'edit')
        return
      }
      if (type.startsWith('format')) e.preventDefault()
    }

    /** After the browser's own input: take over the text, turn finished addresses into tags. */
    const takeOver = (): void => {
      const next = readText(el)
      const at = current()
      show(next, at, segmentsWhileTyping(next, at.start))
    }
    const onInput = (): void => {
      if (!composing) return takeOver()
      // Leave the DOM alone while the IME is working in it
      text.current = readText(el)
      cb.current.onChange(text.current)
    }
    const onCompositionStart = (): void => {
      remember('edit', current())
      composing = true
    }
    const onCompositionEnd = (): void => {
      composing = false
      takeOver()
    }

    const onKey = (e: globalThis.KeyboardEvent): void => {
      const mod = e.metaKey || e.ctrlKey
      if (!mod || e.altKey) return
      const key = e.key.toLowerCase()
      const redo = (key === 'z' && e.shiftKey) || (key === 'y' && e.ctrlKey)
      if (!redo && key !== 'z') return
      e.preventDefault()
      if (redo) redoStep()
      else undoStep()
    }
    const onCopy = (e: ClipboardEvent): void => {
      const at = current()
      if (at.start === at.end || !e.clipboardData) return
      e.preventDefault()
      e.clipboardData.setData('text/plain', text.current.slice(at.start, at.end))
      if (e.type === 'cut') replace(at, '', 'delete')
    }
    const onSelection = (): void => {
      if (composing || document.activeElement !== el) return
      const at = readSelection(el)
      if (!at) return
      // Should the browser put the cursor inside a tag, where nothing can be typed: move it to the nearer side
      const s = window.getSelection()!
      const tag = s.isCollapsed ? [...el.childNodes].find((n) => isTag(n) && n.contains(s.anchorNode)) : undefined
      if (tag) {
        const pos = s.anchorOffset === 0 ? at.end - textOf(tag).length : at.end
        select(pos, pos)
        return
      }
      sel.current = at
      cb.current.onCaret?.(at.start)
    }
    // Leaving the field finishes an address that was being typed
    const onBlur = (): void => {
      if (!composing) draw(el, tagged(text.current))
    }
    // Click on a tag: cursor to the nearer side (inside the tag nothing can be typed)
    const onMouseDown = (e: MouseEvent): void => {
      const tag = [...el.childNodes].find((n) => isTag(n) && n.contains(e.target as Node)) as HTMLElement | undefined
      if (!tag || e.button !== 0 || e.shiftKey) return
      e.preventDefault()
      const box = tag.getBoundingClientRect()
      const pos = toOffset(el, el, [...el.childNodes].indexOf(tag) + (e.clientX > box.left + box.width / 2 ? 1 : 0))
      el.focus()
      select(pos, pos)
    }
    const onDragStart = (e: DragEvent): void => e.preventDefault()

    el.addEventListener('beforeinput', onBeforeInput)
    el.addEventListener('input', onInput)
    el.addEventListener('compositionstart', onCompositionStart)
    el.addEventListener('compositionend', onCompositionEnd)
    el.addEventListener('keydown', onKey)
    el.addEventListener('copy', onCopy)
    el.addEventListener('cut', onCopy)
    el.addEventListener('blur', onBlur)
    el.addEventListener('mousedown', onMouseDown)
    el.addEventListener('dragstart', onDragStart)
    document.addEventListener('selectionchange', onSelection)
    return () => {
      el.removeEventListener('beforeinput', onBeforeInput)
      el.removeEventListener('input', onInput)
      el.removeEventListener('compositionstart', onCompositionStart)
      el.removeEventListener('compositionend', onCompositionEnd)
      el.removeEventListener('keydown', onKey)
      el.removeEventListener('copy', onCopy)
      el.removeEventListener('cut', onCopy)
      el.removeEventListener('blur', onBlur)
      el.removeEventListener('mousedown', onMouseDown)
      el.removeEventListener('dragstart', onDragStart)
      document.removeEventListener('selectionchange', onSelection)
    }
  }, [])

  return (
    <div className="grid min-w-0">
      {!value && (
        <div aria-hidden className={cx(className, 'pointer-events-none col-start-1 row-start-1 overflow-hidden break-words text-faint!')}>
          {placeholder}
        </div>
      )}
      <div
        ref={root}
        {...aria}
        role="combobox"
        aria-multiline
        aria-placeholder={placeholder}
        aria-disabled={disabled || undefined}
        contentEditable={disabled ? false : 'plaintext-only'}
        suppressContentEditableWarning
        spellCheck
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        className={cx(className, 'col-start-1 row-start-1 overflow-y-auto break-words whitespace-pre-wrap', disabled ? 'cursor-not-allowed' : 'cursor-text')}
      />
    </div>
  )
}
