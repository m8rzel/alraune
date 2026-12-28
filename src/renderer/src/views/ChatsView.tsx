// Chats page: all chats without a project (the sidebar only shows the latest ones), newest first, with a title search.
import { useState } from 'react'
import { MessageSquare, Search } from 'lucide-react'
import { t } from '@shared/i18n'
import { ChatRow, useLooseChats } from '../components/Sidebar'
import { Empty } from '../components/ui'
import { chatDot } from '../lib/statusDots'
import { useStableOrder } from '../lib/stableOrder'

export function ChatsView() {
  const { chats, loading, error } = useLooseChats()
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  const list = needle ? chats.filter((th) => th.title.toLowerCase().includes(needle)) : chats
  const { ordered, listProps, itemRef } = useStableOrder(list, (th) => th.id, (th) => chatDot(th) === 'running', needle)
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-5 px-8 pt-2 pb-12">
          <h1 className="title-28">{t('Chats')}</h1>
          {chats.length > 0 && (
            <label className="flex h-10 items-center gap-2 rounded-xl border border-line2 bg-surface px-3 focus-within:border-line3 focus-within:shadow-ring">
              <Search size={16} className="text-faint" />
              <input aria-label={t('Search chats')} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search chats …')} className="flex-1 border-0 bg-transparent text-[14px] outline-none placeholder:text-faint" />
            </label>
          )}
          {error && <Empty title={t('Chats are not available')}>{error}</Empty>}
          {!error && !loading && chats.length === 0 && (
            <Empty title={t('No chats yet')} icon={<MessageSquare size={20} />}>
              {t('Chats without a project appear here.')}
            </Empty>
          )}
          {chats.length > 0 && list.length === 0 && <div className="py-6 text-center text-[14px] text-muted">{t('No chats match “{q}”.', { q: q.trim() })}</div>}
          <div className="-mx-3 flex flex-col gap-px" {...listProps}>
            {ordered.map((th) => (
              <ChatRow key={th.id} t={th} rowRef={itemRef(th.id)} page={{ q: needle }} />
            ))}
          </div>
        </div>
      </div>
    </main>
  )
}
