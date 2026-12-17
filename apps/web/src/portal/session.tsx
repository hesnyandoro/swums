import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Account } from '@swums/api-contract'
import { createMockCustomerAuth, type CustomerAuthClient, type PortalSession } from './auth'

interface PortalContextValue {
  auth: CustomerAuthClient
  session: PortalSession | null
  setSession: (session: PortalSession | null) => void
  accountId: string | null
  setAccountId: (accountId: string) => void
}

const PortalContext = createContext<PortalContextValue | null>(null)

export function PortalProvider({
  children,
  auth = createMockCustomerAuth(),
  initialSession = null,
}: {
  children: ReactNode
  auth?: CustomerAuthClient
  initialSession?: PortalSession | null
}) {
  const [session, setSession] = useState<PortalSession | null>(initialSession)
  const [accountId, setAccountId] = useState<string | null>(null)
  const value = useMemo(
    () => ({ auth, session, setSession, accountId, setAccountId }),
    [auth, session, accountId],
  )
  return <PortalContext.Provider value={value}>{children}</PortalContext.Provider>
}

export function usePortal(): PortalContextValue {
  const value = useContext(PortalContext)
  if (!value) throw new Error('usePortal must be used within PortalProvider')
  return value
}

export function useSelectedAccount(accounts: readonly Account[] | undefined) {
  const { accountId, setAccountId } = usePortal()
  useEffect(() => {
    if (!accounts || accounts.length === 0) return
    if (accountId && accounts.some((account) => account.id === accountId)) return
    const first = accounts[0]
    if (first) setAccountId(first.id)
  }, [accounts, accountId, setAccountId])
  const selected = accounts?.find((account) => account.id === accountId) ?? accounts?.[0] ?? null
  return { selected, setAccountId }
}
