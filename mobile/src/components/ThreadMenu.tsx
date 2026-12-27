// Menu of a thread in a list (long press): open, mark as read, delete.
import { router } from 'expo-router'
import { INBOX_PROJECT_ID, type Thread } from '@/api/contract'
import { t } from '@/i18n'
import { afterSheet } from '@/lib/afterSheet'
import { useAction } from '@/lib/useAction'
import { useDeleteThread } from '@/lib/useDeleteThread'
import { useRemote } from '@/state/remote'
import { BottomSheet, SheetList } from './Sheet'

export function ThreadMenu({ target, onClose }: { target: { thread: Thread; macId: string } | null; onClose: () => void }) {
  const { conn } = useRemote()
  const act = useAction()
  const deleteThread = useDeleteThread()
  const chat = target?.thread.projectId === INBOX_PROJECT_ID
  return (
    <BottomSheet visible={!!target} onClose={onClose} title={target?.thread.title}>
      <SheetList
        items={[
          { id: 'open', label: t('Open') },
          ...(target?.thread.unread ? [{ id: 'read', label: t('Mark as read') }] : []),
          { id: 'delete', label: chat ? t('Delete chat') : t('Delete thread'), danger: true },
        ]}
        onSelect={(k) => {
          onClose()
          const tp = target && conn(target.macId)?.transport
          if (!target || !tp) return
          const { thread, macId } = target
          if (k === 'open') router.push({ pathname: '/thread/[id]', params: { id: thread.id, mac: macId } })
          if (k === 'read') void act(() => tp.call('threads.markRead', thread.id))
          if (k === 'delete') afterSheet(() => void deleteThread(tp, thread))
        }}
      />
    </BottomSheet>
  )
}
