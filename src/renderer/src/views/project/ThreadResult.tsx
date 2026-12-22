// Completion message of a thread in the project chat (review ready): normal text instead of a card. The short summary comes from the
// thread's last reply (no extra model call); if there are changes, a simple question follows. The user
// replies in the chat, the coordinator merges or discards (thread_merge/thread_discard). File list, costs and
// buttons are in the thread itself.
import { useState } from 'react'
import type { Message } from '@shared/types'
import { Markdown } from '../../components/Markdown'
import { useApi } from '../../lib/api'
import { relTime } from '../../lib/format'
import { useStore } from '../../lib/store'
import { useProjectData } from './ProjectData'
import { requestThreadTab } from './ThreadChanges'
import { calmNotice, stripFinishedHead } from '@shared/notice-text'
import { threadResultState } from '@shared/thread-result'
import { t } from '@shared/i18n'

const SUMMARY_MAX = 420

/** Short summary: text of the completion message without the header, trimmed to a few sentences. */
export function shortSummary(content: string): string {
  const body = stripFinishedHead(content)
  if (body.length <= SUMMARY_MAX) return body
  const cut = body.slice(0, SUMMARY_MAX)
  const at = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('. '))
  return (at > 160 ? cut.slice(0, at + 1) : cut).trimEnd() + ' …'
}

/** latest: most recent completion message of this thread – only it asks, older ones just show their text. */
export function ThreadResult({ m, latest }: { m: Message; latest: boolean }) {
  const { threads, project } = useProjectData()
  const s = useStore()
  const tid = typeof m.meta.threadId === 'string' ? m.meta.threadId : ''
  const th = threads.find((x) => x.id === tid)
  const diff = useApi('threads.diff', tid && latest ? [tid] : null, (e: { type: string; threadId?: string | null }) => e.type === 'thread.updated' && e.threadId === tid)
  const [full, setFull] = useState(false)
  const summary = shortSummary(m.content)
  const fullBody = stripFinishedHead(m.content)
  const state = latest ? threadResultState(th?.status, diff.data, m.createdAt) : null
  const outcome = diff.data?.outcome

  const openChanges = () => {
    if (!th) return
    requestThreadTab(th.id, 'changes')
    s.openThread(project.id, th.id, th.title)
  }
  const [before, after] = t('Should I apply the {changes} to the project?').split('{changes}')

  return (
    <div className="flex flex-col gap-2.5" data-testid="thread-result">
      <div>
        <Markdown text={fullBody ? (full ? fullBody : summary) : calmNotice(m.content)} linkTitles />
        {fullBody.length > summary.length && (
          <button className="mt-1 read-[12px] leading-[1.35] text-muted hover:text-ink" onClick={() => setFull((v) => !v)}>
            {full ? t('Less') : t('Full answer')}
          </button>
        )}
      </div>
      {state === 'ask' && (
        <div className="read-[15px] leading-[1.6]" data-testid="thread-result-question">
          {before}
          <button className="underline decoration-line3 underline-offset-2 hover:decoration-current" title={t('View changes')} onClick={openChanges}>
            {t('changes', undefined, 'apply question')}
          </button>
          {after}
        </div>
      )}
      {state === 'settled' && outcome && (
        <span className="read-[12px] leading-[1.35] text-muted">
          {outcome.kind === 'merged' ? (outcome.detail ? t('Merged into {branch}', { branch: outcome.detail }) : t('Merged into the project branch')) : outcome.kind === 'discarded' ? t('Discarded') : t('Pull request created')} · {relTime(outcome.at)}
        </span>
      )}
    </div>
  )
}
