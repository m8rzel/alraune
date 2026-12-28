// State of pull requests for the links in the chat, read-only via the user's gh CLI: one request for all of them.
import { homedir } from 'node:os'
import { parsePullRequestKey, type PullRequestInfo } from '@shared/pull-requests'
import { ghBinary } from '../review/gh'
import { runCmd } from '../review/git'

const MAX_PER_REQUEST = 50

const FIELDS =
  'state isDraft title additions deletions commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }'

interface RawPullRequest {
  state?: string
  isDraft?: boolean
  title?: string
  additions?: number
  deletions?: number
  commits?: { nodes?: ({ commit?: { statusCheckRollup?: { state?: string } | null } } | null)[] | null } | null
}

function toInfo(raw: RawPullRequest): PullRequestInfo {
  const rollup = raw.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state
  return {
    state: raw.state === 'MERGED' ? 'merged' : raw.state === 'CLOSED' ? 'closed' : raw.isDraft ? 'draft' : 'open',
    title: raw.title ?? '',
    additions: raw.additions ?? 0,
    deletions: raw.deletions ?? 0,
    checks: !rollup ? null : rollup === 'SUCCESS' ? 'passed' : rollup === 'FAILURE' || rollup === 'ERROR' ? 'failed' : 'running'
  }
}

/** States by key (owner/repo#12). What cannot be read (no gh, not signed in, offline, no access) is missing. */
export async function pullRequestStates(keys: string[]): Promise<Record<string, PullRequestInfo>> {
  const bin = ghBinary()
  // parsePullRequestKey only lets names through that need no escaping in the query
  const wanted = [...new Set(keys)].flatMap((key) => {
    const ref = parsePullRequestKey(key)
    return ref ? [{ key, ref }] : []
  }).slice(0, MAX_PER_REQUEST)
  if (!bin || !wanted.length) return {}
  const parts = wanted.map(({ ref }, i) => `p${i}: repository(owner: "${ref.owner}", name: "${ref.repo}") { pullRequest(number: ${ref.number}) { ${FIELDS} } }`)
  const r = await runCmd(bin, ['api', 'graphql', '--hostname', 'github.com', '-f', `query=query { ${parts.join(' ')} }`], {
    cwd: homedir(),
    env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    timeoutMs: 20_000
  })
  // If only some are unreadable, gh reports an error but still prints the answer for the others
  let data: Record<string, { pullRequest?: RawPullRequest | null } | null> | null | undefined
  try {
    data = (JSON.parse(r.out) as { data?: typeof data }).data
  } catch {
    return {}
  }
  const out: Record<string, PullRequestInfo> = {}
  wanted.forEach(({ key }, i) => {
    const raw = data?.[`p${i}`]?.pullRequest
    if (raw) out[key] = toInfo(raw)
  })
  return out
}
