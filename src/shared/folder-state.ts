// The project folder is behind its remote branch: what the user reads about it (hint in the project, line in the thread).
import { t, tn } from './i18n'

export interface FolderState {
  /** Branch checked out in the project folder. */
  branch: string
  /** Changes (commits) on the remote branch that the folder does not have yet, always > 0. */
  behind: number
  /**
   * Why the folder was not updated by itself. 'changes': uncommitted changes the update would not touch, so it is safe on
   * click. null: nothing in the way, the last attempt just failed.
   */
  blocker: 'changes' | 'overlap' | 'diverged' | 'operation' | 'thread' | null
  /** Uncommitted files that the update would also change ('overlap'). */
  files: number
}

/** May the user update with a click? */
export const canUpdateFolder = (s: FolderState): boolean => s.blocker === 'changes' || s.blocker === null

export function folderBehindText(s: FolderState): string {
  return tn(s.behind, 'The project folder is {count} change behind.', 'The project folder is {count} changes behind.')
}

export function folderReason(s: FolderState): string {
  switch (s.blocker) {
    case 'changes':
      return t('You have changes there that are not committed. They stay as they are when you update.')
    case 'overlap':
      return tn(s.files, 'You also changed {count} of these files there. Commit it first.', 'You also changed {count} of these files there. Commit them first.')
    case 'diverged':
      return t('It also has commits of its own that are not pushed. Both have to be merged first.')
    case 'operation':
      return t('A merge or rebase is still unfinished there. Finish it first.')
    case 'thread':
      return t('A thread is working right there. It updates once the thread is done.')
    default:
      return t('Updating by itself did not work.')
  }
}
