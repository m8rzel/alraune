// Delete a thread or chat with confirmation, as on the desktop: the Mac says beforehand what would be stopped or lost, or
// why it is not possible. It refuses if more would be lost by then than was confirmed.
import { useCallback } from 'react'
import { Alert } from 'react-native'
import { INBOX_PROJECT_ID, type Thread } from '@/api/contract'
import { errorText, RemoteCallError, type Transport } from '@/api/transport'
import { t, tn } from '@/i18n'
import { useAction } from './useAction'

export function useDeleteThread() {
  const act = useAction()
  return useCallback(
    async (tp: Transport, thread: Pick<Thread, 'id' | 'title' | 'projectId'>, onDeleted?: () => void): Promise<void> => {
      const chat = thread.projectId === INBOX_PROJECT_ID
      const title = chat ? t('Delete chat?') : t('Delete thread?')
      let lost
      try {
        lost = await tp.call('threads.deletePreview', thread.id)
      } catch (err) {
        const old = err instanceof RemoteCallError && err.status === 403
        Alert.alert(t('That didn’t work'), old ? t('Alraune on this Mac is too old for this. Update it there, then try again.') : errorText(err))
        return
      }
      const { running, unappliedFiles } = lost
      const text = [
        running ? (chat ? t('This chat is still working and will be stopped.') : t('This thread is still working and will be stopped.')) : null,
        unappliedFiles === null
          ? t('Its changes may not be in the project yet and will be lost.')
          : unappliedFiles > 0
            ? tn(unappliedFiles, '{count} changed file isn’t in the project yet and will be lost.', '{count} changed files aren’t in the project yet and will be lost.')
            : null,
        t('“{title}” will be deleted with all its messages. This can’t be undone.', { title: thread.title }),
      ]
      const remove = async () => {
        const ok = await act(() => tp.call('threads.delete', thread.id, { stop: running, discardChanges: running || unappliedFiles !== 0 }), { confirm: title })
        if (ok) onDeleted?.()
      }
      Alert.alert(title, text.filter(Boolean).join(' '), [
        { text: t('Cancel'), style: 'cancel' },
        { text: t('Delete'), style: 'destructive', onPress: () => void remove() },
      ])
    },
    [act]
  )
}
