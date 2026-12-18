import { useId, useMemo, useState, type ReactNode } from 'react'
import { cx } from './cx'
import { downloadCsv, toCsv } from './csv'
import { Button } from './button'
import { Icon } from './icons'
import { controlClass } from './field'
import { EmptyState, LoadingState } from './states'
import { useI18n } from '../i18n'
import { useUiText } from './text'

export interface DataColumn<Row> {
  id: string
  header: string
  cell: (row: Row) => ReactNode
  text: (row: Row) => string
  sortValue?: (row: Row) => string | number
  align?: 'start' | 'end'
  sortable?: boolean
}

export interface DataFilter<Row> {
  id: string
  label: string
  options: readonly { value: string; label: string }[]
  match: (row: Row, value: string) => boolean
}

export interface DataTableProps<Row> {
  columns: readonly DataColumn<Row>[]
  rows: readonly Row[]
  getRowKey: (row: Row) => string
  filters?: readonly DataFilter<Row>[]
  loading?: boolean
  /** When set, the visible rows are paged after search, filters, and sort. */
  pageSize?: number
  filename?: string
  onExportCsv?: (csv: string, filename: string) => void
  /** Server export. The button calls this instead of building a CSV in the browser. */
  onDownloadRequest?: () => void
  downloading?: boolean
  emptyTitle?: string
  rowClassName?: (row: Row) => string | undefined
}

type SortState = { id: string; direction: 'asc' | 'desc' } | null

function compareValues(left: string | number, right: string | number, locale: string): number {
  if (typeof left === 'number' && typeof right === 'number') return left - right
  return String(left).localeCompare(String(right), locale, { numeric: true })
}

export function DataTable<Row>({
  columns,
  rows,
  getRowKey,
  filters = [],
  loading = false,
  pageSize,
  filename = 'report.csv',
  onExportCsv,
  onDownloadRequest,
  downloading = false,
  emptyTitle,
  rowClassName,
}: DataTableProps<Row>) {
  const { locale } = useI18n()
  const t = useUiText()
  const searchId = useId()
  const [query, setQuery] = useState('')
  const [filterValues, setFilterValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(filters.map((filter) => [filter.id, filter.options[0]?.value ?? ''])),
  )
  const [sort, setSort] = useState<SortState>(null)
  const [page, setPage] = useState(0)

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase(locale)
    const matched = rows.filter((row) => {
      const filtersPass = filters.every((filter) => filter.match(row, filterValues[filter.id] ?? ''))
      if (!filtersPass) return false
      if (!needle) return true
      return columns.some((column) => column.text(row).toLocaleLowerCase(locale).includes(needle))
    })
    if (!sort) return matched
    const column = columns.find((item) => item.id === sort.id)
    if (!column) return matched
    const direction = sort.direction === 'asc' ? 1 : -1
    return [...matched].sort((left, right) => {
      const a = column.sortValue ? column.sortValue(left) : column.text(left)
      const b = column.sortValue ? column.sortValue(right) : column.text(right)
      return compareValues(a, b, locale) * direction
    })
  }, [columns, filterValues, filters, locale, query, rows, sort])

  const pageCount = pageSize && pageSize > 0 ? Math.max(1, Math.ceil(visible.length / pageSize)) : 1
  const safePage = pageSize ? Math.min(page, pageCount - 1) : 0
  const shown = pageSize && pageSize > 0 ? visible.slice(safePage * pageSize, safePage * pageSize + pageSize) : visible
  const showPager = Boolean(pageSize && pageSize > 0 && visible.length > pageSize)

  function toggleSort(id: string) {
    setPage(0)
    setSort((current) => {
      if (!current || current.id !== id) return { id, direction: 'asc' }
      if (current.direction === 'asc') return { id, direction: 'desc' }
      return { id, direction: 'asc' }
    })
  }

  function exportCsv() {
    if (onDownloadRequest) {
      onDownloadRequest()
      return
    }
    const csv = toCsv(
      columns.map((column) => column.header),
      visible.map((row) => columns.map((column) => column.text(row))),
    )
    if (onExportCsv) onExportCsv(csv, filename)
    else downloadCsv(filename, csv)
  }

  return (
    <div className="flex w-full flex-col gap-3">
      <div role="search" className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <label htmlFor={searchId} className="sr-only">
            {t('ui.table.searchLabel')}
          </label>
          <div className="relative">
            <span className="text-muted pointer-events-none absolute top-1/2 left-3 -translate-y-1/2">
              <Icon name="search" size={20} />
            </span>
            <input
              id={searchId}
              type="search"
              value={query}
              placeholder={t('ui.table.searchPlaceholder')}
              className={cx(controlClass(false), 'ps-10')}
              onChange={(event) => {
                setPage(0)
                setQuery(event.target.value)
              }}
            />
          </div>
        </div>
        {filters.map((filter) => (
          <label key={filter.id} className="flex min-w-36 flex-col gap-1">
            <span className="sr-only">{filter.label}</span>
            <select
              aria-label={filter.label}
              className={controlClass(false)}
              value={filterValues[filter.id] ?? ''}
              onChange={(event) => {
                setPage(0)
                setFilterValues((current) => ({ ...current, [filter.id]: event.target.value }))
              }}
            >
              {filter.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        <Button
          variant="secondary"
          className="ms-auto"
          onClick={exportCsv}
          disabled={loading || downloading}
          loading={downloading}
        >
          <Icon name="download" size={20} />
          {t('ui.table.download')}
        </Button>
      </div>
      {loading ? <LoadingState label={t('ui.table.loading')} /> : null}
      {!loading && visible.length === 0 ? <EmptyState title={emptyTitle ?? t('ui.table.empty')} /> : null}
      {!loading && visible.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-base">
            <thead className="bg-surface-alt">
              <tr>
                {columns.map((column) => {
                  const active = sort?.id === column.id ? sort.direction : null
                  const ariaSort = column.sortable === false ? undefined : active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : 'none'
                  return (
                    <th
                      key={column.id}
                      scope="col"
                      aria-sort={ariaSort}
                      className={cx('p-2 text-start font-medium', column.align === 'end' && 'text-end')}
                    >
                      {column.sortable === false ? (
                        column.header
                      ) : (
                        <button
                          type="button"
                          className="inline-flex min-h-tap items-center gap-1 font-medium"
                          onClick={() => toggleSort(column.id)}
                        >
                          {column.header}
                        </button>
                      )}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={getRowKey(row)} className={cx('border-divider border-t', rowClassName?.(row))}>
                  {columns.map((column) => (
                    <td key={column.id} className={cx('p-2', column.align === 'end' && 'text-end tabular-nums')}>
                      {column.cell(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {showPager ? (
        <nav aria-label={t('ui.table.pagination')} className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" onClick={() => setPage(Math.max(0, safePage - 1))} disabled={safePage === 0}>
            {t('ui.table.previous')}
          </Button>
          <p aria-live="polite" className="text-caption tabular-nums">
            {t('ui.table.page')} {safePage + 1} / {pageCount}
          </p>
          <Button variant="secondary" onClick={() => setPage(safePage + 1)} disabled={safePage >= pageCount - 1}>
            {t('ui.table.next')}
          </Button>
        </nav>
      ) : null}
    </div>
  )
}
