/** Spec §8.1: about 300 KB after on-device compression. The upload cap is 512 KB. */
export const PHOTO_TARGET_BYTES = 300_000
export const PHOTO_MAX_BYTES = 512_000

export async function compressWithEncoder(
  encode: (quality: number, edge: number) => Promise<Blob>,
): Promise<Blob> {
  let edge = 1600
  let quality = 0.72
  let best: Blob | null = null
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const blob = await encode(quality, edge)
    if (!best || blob.size < best.size) best = blob
    if (blob.size <= PHOTO_TARGET_BYTES) return blob
    if (quality > 0.45) quality = Math.round((quality - 0.12) * 100) / 100
    else edge = Math.round(edge * 0.75)
  }
  if (best && best.size <= PHOTO_MAX_BYTES) return best
  throw new Error('PHOTO_TOO_LARGE')
}

export async function compressPhoto(file: Blob): Promise<Blob> {
  if (file.size <= PHOTO_TARGET_BYTES && /image\/(?:jpeg|webp)/.test(file.type)) return file
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    if (file.size <= PHOTO_MAX_BYTES) return file
    throw new Error('PHOTO_TOO_LARGE')
  }
  const bitmap = await createImageBitmap(file)
  try {
    return await compressWithEncoder(async (quality, edge) => {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
      const width = Math.max(1, Math.round(bitmap.width * scale))
      const height = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('PHOTO_TOO_LARGE')
      context.drawImage(bitmap, 0, 0, width, height)
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((next) => resolve(next), 'image/jpeg', quality)
      })
      if (!blob) throw new Error('PHOTO_TOO_LARGE')
      return blob
    })
  } finally {
    bitmap.close()
  }
}
