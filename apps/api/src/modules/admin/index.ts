/**
 * B3.03 Admin APIs: Customer 360, meters/swaps, tariffs, billing settings,
 * approvals inbox, dashboard lists, Kenya DPA data-rights.
 */
export { AdminError, adminErrorEnvelopeCode, adminErrorHttpStatus } from './errors'
export { insertAudit, resolveStaff, countActiveAdmins, withTransaction } from './audit'
export {
  listCustomers,
  createCustomer,
  updateCustomer,
  getCustomer360,
  anonymisedPhone,
} from './customers'
export { listAccounts, getAccountDetail, createAccount } from './accounts'
export { listMeters, createMeter, assignMeter, createMeterSwap } from './meters'
export { listTariffs, getTariff, publishTariff } from './tariffs'
export { getBillingSettings, updateBillingSettings } from './billing-settings'
export { listApprovals, decideApproval } from './approvals'
export { getAdminDashboard } from './dashboard'
export { runCustomerDataRights } from './data-rights'
