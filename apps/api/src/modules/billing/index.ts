/**
 * Billing and tariff boundary. Pure functions only: no database, clock or I/O.
 * B1.06: tariff engine, half-up whole-shilling rounding (INV-09).
 */
export const billingModuleId = 'billing' as const

export { BillingInputError, roundHalfUpToShilling } from './decimal'
export { parseTariff, type SlabCharge, type Tariff, type TariffInput, type TariffSlabInput } from './tariff'
export {
  calculateWaterInvoice,
  splitVolumeByDays,
  waterChargeKes,
  type InvoiceLineDraft,
  type InvoiceLineType,
  type WaterInvoice,
  type WaterSliceInput,
} from './invoice'
