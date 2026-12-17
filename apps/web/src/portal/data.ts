import { useQuery } from '@tanstack/react-query'
import {
  getPaymentIntent,
  getPortalDashboard,
  getPortalInvoice,
  getPortalMe,
  listPortalInvoices,
  listPortalReceipts,
} from './api'
import { presentIntent } from './intent'
import { useOnline } from './online'
import { usePortal, useSelectedAccount } from './session'

export function usePortalMe() {
  const { session } = usePortal()
  const online = useOnline()
  return useQuery({
    queryKey: ['portal', 'me', session?.accessToken],
    enabled: Boolean(session) && online,
    queryFn: () => getPortalMe(session!.accessToken),
  })
}

export function usePortalAccount() {
  const me = usePortalMe()
  const { selected, setAccountId } = useSelectedAccount(me.data?.accounts)
  return { me, selected, setAccountId, customer: me.data?.customer ?? null }
}

export function useDashboard(accountId: string | null) {
  const { session } = usePortal()
  const online = useOnline()
  return useQuery({
    queryKey: ['portal', 'dashboard', session?.accessToken, accountId],
    enabled: Boolean(session && accountId) && online,
    queryFn: () => getPortalDashboard(session!.accessToken, accountId!),
  })
}

export function useInvoices(accountId: string | null) {
  const { session } = usePortal()
  const online = useOnline()
  return useQuery({
    queryKey: ['portal', 'invoices', session?.accessToken, accountId],
    enabled: Boolean(session && accountId) && online,
    queryFn: () => listPortalInvoices(session!.accessToken, accountId!),
  })
}

export function useInvoice(accountId: string | null, invoiceId: string | undefined) {
  const { session } = usePortal()
  const online = useOnline()
  return useQuery({
    queryKey: ['portal', 'invoice', session?.accessToken, accountId, invoiceId],
    enabled: Boolean(session && accountId && invoiceId) && online,
    queryFn: () => getPortalInvoice(session!.accessToken, accountId!, invoiceId!),
  })
}

export function useReceipts(accountId: string | null) {
  const { session } = usePortal()
  const online = useOnline()
  return useQuery({
    queryKey: ['portal', 'receipts', session?.accessToken, accountId],
    enabled: Boolean(session && accountId) && online,
    queryFn: () => listPortalReceipts(session!.accessToken, accountId!),
  })
}

export function useIntent(intentId: string | undefined) {
  const { session } = usePortal()
  const online = useOnline()
  return useQuery({
    queryKey: ['portal', 'intent', session?.accessToken, intentId],
    enabled: Boolean(session && intentId) && online,
    queryFn: () => getPaymentIntent(session!.accessToken, intentId!),
    refetchInterval: (query) => {
      const data = query.state.data
      if (!data) return 3000
      const view = presentIntent(data)
      return view === 'PENDING' || view === 'CONFIRMING' ? 3000 : false
    },
  })
}
