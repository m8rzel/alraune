// Sidebar as a custom overlay from the left (like in the Claude iOS app), in addition to the tab bar at the bottom.
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'

const Ctx = createContext<{ open: boolean; setOpen: (v: boolean) => void }>({ open: false, setOpen: () => {} })

export function DrawerProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const value = useMemo(() => ({ open, setOpen }), [open])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useDrawer = () => useContext(Ctx)
