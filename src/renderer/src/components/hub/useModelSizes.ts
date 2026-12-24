// The app's side of the size sliders in a 3D model: the sandboxed page asks, the main process builds. Only messages from the own
// iframe count; which model is meant is decided here and never by the page.
import { useEffect, type RefObject } from 'react'
import { MODEL_SIZES_MESSAGE, type SizesToApp, type SizesToPage } from '@shared/model3d'
import { tn } from '@shared/i18n'
import { friendlyError, invoke } from '../../lib/api'
import { toast } from '../../lib/toast'

export function useModelSizes(frame: RefObject<HTMLIFrameElement | null>, artifactId: string | undefined, active: boolean): void {
  useEffect(() => {
    if (!artifactId || !active) return
    let busy = false
    const onMessage = async (e: MessageEvent): Promise<void> => {
      const page = frame.current?.contentWindow
      const m = e.data as SizesToApp | null
      if (!page || e.source !== page || m?.type !== MODEL_SIZES_MESSAGE) return
      const reply = (a: SizesToPage): void => page.postMessage(a, '*')
      if (m.op === 'hello') {
        if (await invoke('hub.models.resizable', artifactId).catch(() => false)) reply({ type: MODEL_SIZES_MESSAGE, op: 'host' })
        return
      }
      if ((m.op !== 'preview' && m.op !== 'save') || typeof m.sizes !== 'object' || !m.sizes || busy) return
      busy = true
      const answer = { type: MODEL_SIZES_MESSAGE, op: 'answer', nr: m.nr } as const
      try {
        if (m.op === 'preview') reply({ ...answer, preview: await invoke('hub.models.previewSizes', artifactId, m.sizes) })
        else {
          const { dropped } = await invoke('hub.models.saveSizes', artifactId, m.sizes)
          if (dropped) toast.error(tn(dropped, 'One load test no longer fits the new sizes and was removed.', '{count} load tests no longer fit the new sizes and were removed.'))
          reply(answer)
        }
      } catch (err) {
        reply({ ...answer, error: friendlyError(err) })
      } finally {
        busy = false
      }
    }
    const listen = (e: MessageEvent): void => void onMessage(e)
    window.addEventListener('message', listen)
    return () => window.removeEventListener('message', listen)
  }, [frame, artifactId, active])
}
