import { useI18n } from '../i18n'
import { uiMessages, type UiMessageKey } from './messages'

/** UI copy stays in this module so the shell catalog does not ship it. */
export function useUiText(): (key: UiMessageKey) => string {
  const { locale } = useI18n()
  return (key) => uiMessages[locale][key]
}
