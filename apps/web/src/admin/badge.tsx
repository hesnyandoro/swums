import { BADGE_STATUSES, StatusBadge, type BadgeStatus } from '../ui'

export function StaffBadge({ status }: { status: string }) {
  if (Object.prototype.hasOwnProperty.call(BADGE_STATUSES, status)) {
    return <StatusBadge status={status as BadgeStatus} />
  }
  return <span>{status}</span>
}
