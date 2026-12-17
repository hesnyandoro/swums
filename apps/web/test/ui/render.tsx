import { render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { I18nProvider, type Locale } from '../../src/i18n'

export function renderUi(ui: ReactElement, locale: Locale = 'en-KE') {
  return render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>)
}
