/**
 * Non-blocking server flags on a reading (spec §8.1).
 * Clock skew (>10 min) and GPS distance (>50 m) never reject the upload.
 */

import type { ReadingFlag } from '@swums/api-contract'

export const CLOCK_SKEW_MS = 10 * 60 * 1000
export const GPS_FLAG_METRES = 50

const EARTH_RADIUS_M = 6_371_000

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180
}

/** Haversine distance in metres between two WGS84 points. */
export function haversineMetres(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const dLat = toRadians(b.lat - a.lat)
  const dLng = toRadians(b.lng - a.lng)
  const lat1 = toRadians(a.lat)
  const lat2 = toRadians(b.lat)
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function detectClockSkew(capturedAtDevice: Date, receivedAtServer: Date): boolean {
  return Math.abs(capturedAtDevice.getTime() - receivedAtServer.getTime()) > CLOCK_SKEW_MS
}

export function detectGpsDistance(
  gps: { lat: number; lng: number } | null | undefined,
  property: { lat: number; lng: number } | null | undefined,
): boolean {
  if (!gps || !property) return false
  return haversineMetres(gps, property) > GPS_FLAG_METRES
}

export function buildFlags(input: {
  clockSkew: boolean
  gpsDistance: boolean
  previousMismatch: boolean
  photoPending: boolean
}): ReadingFlag[] {
  const flags: ReadingFlag[] = []
  if (input.clockSkew) flags.push('CLOCK_SKEW')
  if (input.gpsDistance) flags.push('GPS_DISTANCE')
  if (input.previousMismatch) flags.push('PREVIOUS_MISMATCH')
  if (input.photoPending) flags.push('PHOTO_PENDING')
  return flags
}
