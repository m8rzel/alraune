import { CircleCheck, MessageCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import { useThreadLinks } from '../lib/threadLinks'

/** Reference to a thread in the text: symbol (speech bubble, check when done) and title; opens the thread in the app. */
export function ThreadAnchor({ threadId, children }: { threadId: string | null; children?: ReactNode }) {
  const links = useThreadLinks()
  const target = threadId ? links?.find(threadId) : undefined
  // Without a project around it, or if the thread is gone: just the title
  if (!links || !target) return <span>{children}</span>
  const Icon = target.done ? CircleCheck : MessageCircle
  return (
    <a
      href="#"
      className="md-thread-link"
      title={t('Open thread')}
      onClick={(e) => {
        e.preventDefault()
        target.open()
      }}
    >
      <Icon size={15} aria-hidden />
      {children}
    </a>
  )
}
