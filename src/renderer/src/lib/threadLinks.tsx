// Lets Markdown text open threads of the surrounding project (links from @shared/thread-links).
import { createContext, useContext } from 'react'

export interface ThreadLinkApi {
  /** Thread of this project; undefined = not (or no longer) here. */
  find: (threadId: string) => { done: boolean; open: () => void } | undefined
}

const Ctx = createContext<ThreadLinkApi | null>(null)

export const ThreadLinkProvider = Ctx.Provider
export const useThreadLinks = (): ThreadLinkApi | null => useContext(Ctx)
