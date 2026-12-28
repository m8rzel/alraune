// Link to a GitHub pull request: symbol and color show its state and follow it live (open, draft, merged, closed).
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react'
import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import { pullRequestKey, type PullRequestInfo, type PullRequestRef } from '@shared/pull-requests'
import { usePullRequest } from '../lib/pullRequests'

const ICONS = { open: GitPullRequest, draft: GitPullRequestDraft, merged: GitMerge, closed: GitPullRequestClosed }

function stateLabel(info: PullRequestInfo): string {
  if (info.state === 'merged') return t('Merged', undefined, 'pull request')
  if (info.state === 'closed') return t('Closed', undefined, 'pull request')
  return info.state === 'draft' ? t('Draft', undefined, 'pull request') : t('Open', undefined, 'pull request')
}

function describe(key: string, info: PullRequestInfo | undefined): string {
  if (!info) return key
  const checks = info.state === 'merged' || info.state === 'closed' ? null : info.checks
  const parts = [stateLabel(info), `+${info.additions} −${info.deletions}`]
  if (checks) parts.push(checks === 'passed' ? t('Checks passed') : checks === 'failed' ? t('Checks failed') : t('Checks running'))
  return `${info.title}\n${key}\n${parts.join(' · ')}`
}

/** State symbol and tooltip of a pull request, for links that bring their own look. */
export function usePullRequestLook(pr: PullRequestRef | null): { icon: ReactNode; title: string } | null {
  const key = pr && pullRequestKey(pr)
  const info = usePullRequest(key)
  if (!key) return null
  const Icon = ICONS[info?.state ?? 'open']
  return {
    // key: a new symbol fades in when the state changes
    icon: <Icon key={info?.state ?? 'unknown'} className="pr-icon" data-state={info?.state ?? 'unknown'} role="img" aria-label={info ? stateLabel(info) : t('Pull request')} />,
    title: describe(key, info)
  }
}

export function PullRequestLink({ href, pr, children }: { href: string; pr: PullRequestRef; children?: ReactNode }) {
  const look = usePullRequestLook(pr)
  return (
    <a href={href} target="_blank" rel="noreferrer" className="pr-link" title={look?.title} data-testid="pr-link">
      {/* The joiner keeps the symbol on the same line as the first word */}
      {look?.icon}
      {'\u2060'}
      {children ?? `PR ${pr.number}`}
    </a>
  )
}
