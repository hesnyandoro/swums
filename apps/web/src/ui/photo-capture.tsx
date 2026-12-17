import { useEffect, useId, useRef, useState } from 'react'
import { Button } from './button'
import { Icon } from './icons'
import { useUiText } from './text'

export function PhotoCapture({ onChange }: { onChange?: (file: File | null) => void }) {
  const t = useUiText()
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview)
    }
  }, [preview])

  function clear() {
    if (preview && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(preview)
    setPreview(null)
    setFile(null)
    setError(null)
    onChange?.(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  function onPick(list: FileList | null) {
    const next = list?.[0]
    if (!next) return
    if (!next.type.startsWith('image/')) {
      setError(t('ui.photo.invalid'))
      onChange?.(null)
      return
    }
    if (preview && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(preview)
    const url = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(next) : ''
    setError(null)
    setFile(next)
    setPreview(url || null)
    onChange?.(next)
  }

  return (
    <div className="flex w-full max-w-sm flex-col items-start gap-3">
      <label
        htmlFor={inputId}
        className="border-border bg-surface inline-flex min-h-tap min-w-tap cursor-pointer items-center gap-2 rounded-md border px-6 font-medium"
      >
        <Icon name="camera" size={20} />
        {file ? t('ui.photo.retake') : t('ui.photo.take')}
      </label>
      <input
        id={inputId}
        ref={inputRef}
        className="sr-only"
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(event) => onPick(event.target.files)}
      />
      {error ? (
        <p role="alert" aria-live="assertive" className="text-failed-fg">
          {error}
        </p>
      ) : null}
      {file && !error ? (
        <p role="status" aria-live="polite">
          {t('ui.photo.ready')}
        </p>
      ) : null}
      {preview ? (
        <img src={preview} alt={t('ui.photo.alt')} className="border-border max-h-48 max-w-full rounded-md border" />
      ) : null}
      {file ? (
        <Button variant="secondary" onClick={clear}>
          {t('ui.photo.remove')}
        </Button>
      ) : null}
    </div>
  )
}
