import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import {
  getPaymentIntent,
  getPortalDashboard,
  getPortalInvoice,
  getPortalMe,
  listPortalAccounts,
  listPortalInvoices,
  listPortalReceipts,
} from './api'
import { isRevokedSession, isSignInDisabled } from './access'
import { presentIntent } from './intent'
import { useOnline } from './online'
import { usePortal, useSelectedAccount } from './session'

/** 401 TOKEN_STALE / UNAUTHENTICATED and 503 SIGNIN_DISABLED leave the signed-in UI. */
export function usePortalAuthError(error: unknown) {
  const { disableSignIn, endSession } = usePortal()
  useEffect(() => {
    if (isSignInDisabled(error)) disableSignIn()
    if (isRevokedSession(error)) endSession('revoked')
  }, [error, disableSignIn, endSession])
}

export function usePortalMe() {
  const { session, signInEnabled } = usePortal()
  const online = useOnline()
  const query = useQuery({
    queryKey: ['portal', 'me', session?.accessToken],
    enabled: Boolean(session) && online && signInEnabled,
    queryFn: () => getPortalMe(session!.accessToken),
  })
  usePortalAuthError(query.error)
  return query
}

/** D7 switcher source. One linked account number returns every account that customer owns. */
export function usePortalAccounts() {
  const { session, signInEnabled } = usePortal()
  const online = useOnline()
  const query = useQuery({
    queryKey: ['portal', 'accounts', session?.accessToken],
    enabled: Boolean(session) && online && signInEnabled,
    queryFn: () => listPortalAccounts(session!.accessToken),
  })
  usePortalAuthError(query.error)
  return query
}

export function usePortalAccount() {
  const me = usePortalMe()
  const accountsQuery = usePortalAccounts()
  const listed = accountsQuery.data ?? (accountsQuery.isError ? (me.data?.accounts ?? []) : undefined)
  const { selected, setAccountId } = useSelectedAccount(listed)
  return {
    me,
    accountsQuery,
    accounts: listed ?? [],
    selected,
    setAccountId,
    customer: me.data?.customer ?? null,
    pending: me.isPending || accountsQuery.isPending,
  }
}

export function useDashboard(accountId: string | null) {
  const { session, signInEnabled } = usePortal()
  const online = useOnline()
  const query = useQuery({
    queryKey: ['portal', 'dashboard', session?.accessToken, accountId],
    enabled: Boolean(session && accountId) && online && signInEnabled,
    queryFn: () => getPortalDashboard(session!.accessToken, accountId!),
  })
  usePortalAuthError(query.error)
  return query
}

export function useInvoices(accountId: string | null) {
  const { session, signInEnabled } = usePortal()
  const online = useOnline()
  const query = useQuery({
    queryKey: ['portal', 'invoices', session?.accessToken, accountId],
    enabled: Boolean(session && accountId) && online && signInEnabled,
    queryFn: () => listPortalInvoices(session!.accessToken, accountId!),
  })
  usePortalAuthError(query.error)
  return query
}

export function useInvoice(accountId: string | null, invoiceId: string | undefined) {
  const { session, signInEnabled } = usePortal()
  const online = useOnline()
  const query = useQuery({
    queryKey: ['portal', 'invoice', session?.accessToken, accountId, invoiceId],
    enabled: Boolean(session && accountId && invoiceId) && online && signInEnabled,
    queryFn: () => getPortalInvoice(session!.accessToken, accountId!, invoiceId!),
  })
  usePortalAuthError(query.error)
  return query
}

export function useReceipts(accountId: string | null) {
  const { session, signInEnabled } = usePortal()
  const online = useOnline()
  const query = useQuery({
    queryKey: ['portal', 'receipts', session?.accessToken, accountId],
    enabled: Boolean(session && accountId) && online && signInEnabled,
    queryFn: () => listPortalReceipts(session!.accessToken, accountId!),
  })
  usePortalAuthError(query.error)
  return query
}

export function useIntent(intentId: string | undefined) {
  const { session, signInEnabled } = usePortal()
  const online = useOnline()
  const query = useQuery({
    queryKey: ['portal', 'intent', session?.accessToken, intentId],
    enabled: Boolean(session && intentId) && online && signInEnabled,
    queryFn: () => getPaymentIntent(session!.accessToken, intentId!),
    refetchInterval: (current) => {
      const data = current.state.data
      if (!data) return 3000
      const view = presentIntent(data)
      return view === 'PENDING' || view === 'CONFIRMING' ? 3000 : false
    },
  })
  usePortalAuthError(query.error)
  return query
}
