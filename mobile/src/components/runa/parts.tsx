// Building blocks of Runa's views: leaf, and her news and actions on one Mac.
import Svg, { Path } from 'react-native-svg'
import type { Project, RunaOverview } from '@/api/contract'
import { errorText, RemoteCallError } from '@/api/transport'
import { t } from '@/i18n'
import type { FigureLeaf } from '@/lib/runa'
import type { MacEvent } from '@/state/remote'

const LEAF: Record<FigureLeaf, string> = { work: '#3fae62', calm: '#a9bcae', wait: '#f0b429', done: '#3e63ff' }

export function LeafIcon({ leaf, size = 20 }: { leaf: FigureLeaf; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M4 20C2.5 9.5 9 3 21 3c0 12.5-6.5 18.5-17 17z" fill={LEAF[leaf]} />
      <Path d="M4 20L14 10" stroke="rgba(0,0,0,0.18)" strokeWidth={1.6} strokeLinecap="round" />
    </Svg>
  )
}

export interface RunaData {
  o: RunaOverview
  projects: Project[]
}

export const runaNews = (e: MacEvent) => e.type === 'runa.updated' || e.type === 'projects.changed'

/** An older Alraune does not know her channels and refuses them. */
export const runaError = (err: unknown): Error =>
  new Error(err instanceof RemoteCallError && err.status === 403 ? t('Alraune on this Mac is too old for this. Update it there, then try again.') : errorText(err))
