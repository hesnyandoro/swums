import { useEffect, useState } from 'react'

/** Counts down from `seconds`. `resetKey` starts it again. */
export function useCountdown(seconds: number, resetKey: number): number {
  const [left, setLeft] = useState(seconds)

  useEffect(() => {
    setLeft(seconds)
    const id = setInterval(() => {
      setLeft((current) => (current <= 1 ? 0 : current - 1))
    }, 1000)
    return () => clearInterval(id)
  }, [seconds, resetKey])

  return left
}
