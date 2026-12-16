// Aktivitätskarte für die App-Steuerung: zeigt im Thread, was für die Bedienungshilfen fehlt.
import type { AppControlActivityMeta, AppControlStatus } from '@shared/api/browser'
import type { Message } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { formatAppControlStatus } from './app-control'

export function recordAppControlActivity(scope: { projectId: string; threadId: string | null }, status: AppControlStatus): Message | null {
  if (!scope.threadId) return null
  const meta: AppControlActivityMeta = { activity: 'app', action: 'status', trusted: status.trusted, platform: process.platform, missing: status.missing }
  const m = getRepo().addMessage({
    projectId: scope.projectId,
    threadId: scope.threadId,
    role: 'thread',
    kind: 'activity',
    content: formatAppControlStatus(status),
    meta: meta as unknown as Record<string, unknown>
  })
  emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: m })
  return m
}
