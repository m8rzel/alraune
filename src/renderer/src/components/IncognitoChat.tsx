// Running incognito chat on the home page: history only from the main process's memory (incognito.*).
import { useRef, type RefObject } from 'react'
import { t } from '@shared/i18n'
import { AlertCircle, Ghost, Wrench } from 'lucide-react'
import type { IncognitoChat as Chat } from '@shared/api/incognito'
import { HARNESS_LABELS } from '@shared/types'
import { Markdown } from './Markdown'
import type { ComposerHandle } from './Composer'
import { SelectionReply } from './SelectionReply'
import { UserText } from './UserText'
import { Spinner } from './ui'
import { useStickToBottom } from '../lib/stickToBottom'

export const INCOGNITO_NOTE = 'Incognito chat: not saved, not synced and not added to memory. The providers’ own rules apply on their side.'

/** Hint line below the input (before and during the chat). */
export function IncognitoNote() {
  return (
    <p className="flex items-start gap-2 px-3 text-[13px] leading-[1.45] text-muted">
      <Ghost size={14} className="mt-[2px] flex-none text-ink2" aria-hidden />
      <span>{t(INCOGNITO_NOTE)}</span>
    </p>
  )
}

export function IncognitoMessages({ chat, composer, onSend }: { chat: Chat; composer: RefObject<ComposerHandle | null>; onSend: (text: string) => Promise<unknown> | unknown }) {
  const scroller = useRef<HTMLDivElement>(null)
  useStickToBottom(scroller, chat.id)
  const waiting = chat.status === 'running' && !chat.messages.some((m, i) => i === chat.messages.length - 1 && m.role !== 'user')
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[min(65rem,calc(50%+384px))] flex-col gap-4 px-6 pt-2 pb-6">
        {chat.messages.map((m) => {
          if (m.role === 'user')
            return (
              <div key={m.id} className="flex justify-end">
                <div className="selectable max-w-[480px] rounded-[18px] bg-userbubble px-4 py-[11px] text-[15px] leading-[1.55] break-words whitespace-pre-wrap"><UserText text={m.text} /></div>
              </div>
            )
          if (m.role === 'tool')
            return (
              <div key={m.id} className="flex items-center gap-1.5 text-[13px] text-muted">
                <Wrench size={13} aria-hidden /> <span className="truncate">{m.text}</span>
              </div>
            )
          if (m.role === 'error')
            return (
              <div key={m.id} className="selectable flex items-start gap-2 rounded-xl border border-line bg-raised px-3 py-2.5 text-[13px] text-ink2">
                <AlertCircle size={14} className="mt-[2px] flex-none text-danger" aria-hidden />
                <span>{m.text}</span>
              </div>
            )
          if (m.role === 'status')
            return (
              <div key={m.id} className="text-[13px] text-muted">
                {m.text}
              </div>
            )
          return <Markdown key={m.id} text={m.text} className={m.streaming ? 'caret' : undefined} />
        })}
        {waiting && (
          <div className="flex items-center gap-2 text-[13px] text-muted">
            <Spinner /> {chat.step ?? t('{harness} is thinking …', { harness: HARNESS_LABELS[chat.harness] })}
          </div>
        )}
      </div>
      <SelectionReply key={chat.id} scrollRef={scroller} composer={composer} onSend={onSend} />
    </div>
  )
}
