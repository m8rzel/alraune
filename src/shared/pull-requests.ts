// GitHub pull requests mentioned in text: recognize the address, name it, describe its state.

export type PullRequestState = 'open' | 'draft' | 'merged' | 'closed'

export interface PullRequestInfo {
  state: PullRequestState
  title: string
  additions: number
  deletions: number
  /** Combined result of the checks on the newest commit; null = none or not readable. */
  checks: 'passed' | 'failed' | 'running' | null
}

export interface PullRequestRef {
  owner: string
  repo: string
  number: number
}

const PATH_RE = /^\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d{0,8})(?:\/|$)/
const KEY_RE = /^([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)#([1-9]\d{0,8})$/

/** Pull request behind an address (also its subpages such as /files); null for everything else. */
export function parsePullRequestUrl(url: string | undefined): PullRequestRef | null {
  if (!url || !URL.canParse(url)) return null
  const u = new URL(url)
  if (u.protocol !== 'https:' || !/^(www\.)?github\.com$/.test(u.host)) return null
  const m = PATH_RE.exec(u.pathname)
  return m ? { owner: m[1], repo: m[2], number: Number(m[3]) } : null
}

/** owner/repo#12, the name under which states are requested and kept. */
export const pullRequestKey = (r: PullRequestRef): string => `${r.owner}/${r.repo}#${r.number}`

export function parsePullRequestKey(key: string): PullRequestRef | null {
  const m = KEY_RE.exec(key)
  return m ? { owner: m[1], repo: m[2], number: Number(m[3]) } : null
}
