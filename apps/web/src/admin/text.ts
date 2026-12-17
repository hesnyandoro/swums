import { useI18n } from '../i18n'
import { adminCopy, type AdminKey } from './copy'

export function useAdminText(): (key: AdminKey) => string {
  const { locale } = useI18n()
  return (key) => adminCopy[locale][key]
}
