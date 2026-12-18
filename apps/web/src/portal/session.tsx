import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Account } from '@swums/api-contract'
import { createMockCustomerAuth, type CustomerAuthClient, type PortalSession } from './auth'
import { writePortalSession } from './session-store'

export type PortalNotice = 'revoked' | 'refresh' | null

interface PortalContextValue {
  auth: CustomerAuthClient
  session: PortalSession | null
  setSession: (session: PortalSession | null) => void
  accountId: string | null
  setAccountId: (accountId: string) => void
  /** Build flag, flipped off when the API answers SIGNIN_DISABLED (INV-17). */
  signInEnabled: boolean
  disableSignIn: () => void
  notice: PortalNotice
  /** Drop the bearer and portal cache, then tell the sign-in screen why. */
  endSession: (notice: Exclude<PortalNotice, null>) => void
}

const PortalContext = createContext<PortalContextValue | null>(null)

export function PortalProvider({
  children,
  auth = createMockCustomerAuth(),
  initialSession = null,
  persistSession = false,
}: {
  children: ReactNode
  auth?: CustomerAuthClient
  initialSession?: PortalSession | null
  persistSession?: boolean
}) {
  const queryClient = useQueryClient()
  const [session, setSessionState] = useState<PortalSession | null>(initialSession)
  const [accountId, setAccountId] = useState<string | null>(null)
  const [signInEnabled, setSignInEnabled] = useState(auth.signInEnabled)
  const [notice, setNotice] = useState<PortalNotice>(null)

  const setSession = useCallback(
    (next: PortalSession | null) => {
      setSessionState(next)
      if (persistSession) writePortalSession(next)
      if (next) setNotice(null)
    },
    [persistSession],
  )

  const disableSignIn = useCallback(() => {
    setSignInEnabled(false)
  }, [])

  const endSession = useCallback(
    (nextNotice: Exclude<PortalNotice, null>) => {
      setNotice(nextNotice)
      setSessionState(null)
      setAccountId(null)
      if (persistSession) writePortalSession(null)
      queryClient.removeQueries({ queryKey: ['portal'] })
    },
    [persistSession, queryClient],
  )

  const value = useMemo(
    () => ({
      auth,
      session,
      setSession,
      accountId,
      setAccountId,
      signInEnabled,
      disableSignIn,
      notice,
      endSession,
    }),
    [auth, session, setSession, accountId, signInEnabled, disableSignIn, notice, endSession],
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
