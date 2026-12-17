/**
 * Metering / readings module (B2.01, INV-19, Decision D5).
 * Modules talk only through this interface — no cross-module table access.
 */

export { ReadingsError, readingsErrorToApi, type ReadingsErrorCode } from './errors'
export {
  HIGH_CONSUMPTION_THRESHOLD_M3,
  recomputeConsumption,
  type ConsumptionResult,
} from './consumption'
export {
  CLOCK_SKEW_MS,
  GPS_FLAG_METRES,
  buildFlags,
  detectClockSkew,
  detectGpsDistance,
  haversineMetres,
} from './flags'
export {
  PHOTO_MAX_BYTES,
  PHOTO_URL_TTL_SECONDS,
  createStubPhotoPresigner,
  resolvePhotoPresigner,
  type PhotoPresigner,
  type PhotoUploadGrant,
  type PhotoUploadRequest,
} from './photo-presign'
export {
  assertFitsDials,
  formatVolumeM3,
  normalizeVolumeM3,
  parseVolumeM3,
  volumeFromDb,
} from './volume'
export {
  createAdminReading,
  createReadingPhotoUpload,
  getReaderRoute,
  importReadings,
  listReadings,
  reviewReading,
  submitReading,
  withReadingsTransaction,
} from './readings'
export type {
  AdminReadingInput,
  ImportReadingsInput,
  ListReadingsQuery,
  ReviewReadingInput,
  SubmitReadingInput,
  SubmitReadingResult,
} from './types'
