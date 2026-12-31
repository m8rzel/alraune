// Completion message of a thread in the project chat (review ready): normal text instead of a card. The short summary comes from the
// thread's last reply (no extra model call); if there are changes, a simple question follows. The user
// replies in the chat, the coordinator merges or discards (thread_merge/thread_discard). File list, costs and
// buttons are in the thread itself.
import type { Message } from '@shared/types'
import { useApi } from '../../lib/api'
import { relTime } from '../../lib/format'
import { useStore } from '../../lib/store'
import { useProjectData } from './ProjectData'
import { FoldedText } from './FoldedText'
import { requestThreadTab } from './ThreadChanges'
import { calmNotice, stripFinishedHead } from '@shared/notice-text'
import { detailsOf, foldText, threadResultState } from '@shared/thread-result'
import { PullRequestLink } from '../../components/PullRequestLink'
import { parsePullRequestUrl } from '@shared/pull-requests'
import { t } from '@shared/i18n'

/** Text of a completion message without the head line (the title is already above it); longer older ones are shortened. */
export function ThreadResult({ m, latest }: { m: Message; latest: boolean }) {
  const stored = detailsOf(m)
  const { brief, details } = stored ? { brief: stripFinishedHead(m.content), details: stored } : foldText(stripFinishedHead(m.content))
  return (
    <div className="flex flex-col gap-2.5" data-testid="thread-result">
      <FoldedText text={brief || calmNotice(m.content)} details={details} />
      <ApplyQuestion threadId={typeof m.meta.threadId === 'string' ? m.meta.threadId : ''} at={m.createdAt} latest={latest} />
    </div>
  )
}

/**
 * Below a result: asks whether open changes should be applied, afterwards says what became of them.
 * latest: most recent message about this thread's result – only it asks, older ones just show their text.
 */
export function ApplyQuestion({ threadId, at, latest }: { threadId: string; at: string; latest: boolean }) {
  const { threads, project } = useProjectData()
  const s = useStore()
  const th = threads.find((x) => x.id === threadId)
  const diff = useApi('threads.diff', threadId && latest ? [threadId] : null, (e: { type: string; threadId?: string | null }) => e.type === 'thread.updated' && e.threadId === threadId)
  const state = latest ? threadResultState(th?.status, diff.data, at) : null
  const outcome = diff.data?.outcome
  const pr = outcome?.kind === 'pr' ? parsePullRequestUrl(outcome.detail ?? undefined) : null

  const openChanges = () => {
    if (!th) return
    requestThreadTab(th.id, 'changes')
    s.openThread(project.id, th.id, th.title)
  }
  const [before, after] = t('Should I apply the {changes} to the project?').split('{changes}')

  return (
    <>
      {/* Thread deleted: nothing left to apply */}
      {state === 'ask' && th && (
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
          {outcome.kind === 'merged' ? (outcome.detail ? t('Merged into {branch}', { branch: outcome.detail }) : t('Merged into the project branch')) : outcome.kind === 'discarded' ? t('Discarded') : pr && outcome.detail ? <PullRequestLink href={outcome.detail} pr={pr} /> : t('Pull request created')} · {relTime(outcome.at)}
        </span>
      )}
    </>
  )
}
