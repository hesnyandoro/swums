/**
 * Injectable R2 photo upload signer (spec §8.1).
 * Production wires real R2 credentials via secrets; tests inject a stub with
 * zero secrets and example hostnames only.
 */

export type PhotoUploadRequest = {
  readingId: string
  contentType: 'image/jpeg' | 'image/webp'
  sizeBytes: number
  /** Calendar date used in the object key (Africa/Nairobi). */
  roundDate: string
  /** Instant used for expires_at. */
  now: Date
}

export type PhotoUploadGrant = {
  uploadUrl: string
  photoRef: string
  expiresAt: string
  maxBytes: number
}

export type PhotoPresigner = {
  createUpload(request: PhotoUploadRequest): Promise<PhotoUploadGrant>
}

export const PHOTO_MAX_BYTES = 512_000
export const PHOTO_URL_TTL_SECONDS = 15 * 60

function extensionFor(contentType: PhotoUploadRequest['contentType']): 'jpg' | 'webp' {
  return contentType === 'image/webp' ? 'webp' : 'jpg'
}

function toOffsetIso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, '+00:00')
}

/**
 * Test / local stub: returns a deterministic example URL and key.
 * Never embeds credentials; safe for public-repo fixtures.
 */
export function createStubPhotoPresigner(
  options: { baseUrl?: string; maxBytes?: number; ttlSeconds?: number } = {},
): PhotoPresigner {
  const baseUrl = options.baseUrl ?? 'https://uploads.example.com'
  const maxBytes = options.maxBytes ?? PHOTO_MAX_BYTES
  const ttlSeconds = options.ttlSeconds ?? PHOTO_URL_TTL_SECONDS

  return {
    async createUpload(request) {
      if (request.sizeBytes <= 0) {
        throw new Error('size_bytes must be positive')
      }
      if (request.sizeBytes > maxBytes) {
        throw new Error('PHOTO_TOO_LARGE')
      }
      const ext = extensionFor(request.contentType)
      const photoRef = `photos/${request.roundDate}/${request.readingId}.${ext}`
      const expires = new Date(request.now.getTime() + ttlSeconds * 1000)
      const uploadUrl = `${baseUrl.replace(/\/$/, '')}/${photoRef}?signature=example`
      return {
        uploadUrl,
        photoRef,
        expiresAt: toOffsetIso(expires),
        maxBytes,
      }
    },
  }
}

/** Default Worker binding: stub until R2 credential secrets are wired in deploy. */
export function resolvePhotoPresigner(_env: unknown): PhotoPresigner {
  return createStubPhotoPresigner()
}
