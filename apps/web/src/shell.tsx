import type { ReactNode } from 'react'
import { healthPath } from './api'

export function Shell(props: { title: string; lede: string; children?: ReactNode }) {
  return (
    <main className="bg-surface text-text min-h-screen p-4 font-sans">
      <h1 className="text-primary text-2xl">{props.title}</h1>
      <p className="text-muted mt-2 max-w-prose">{props.lede}</p>
      <p className="text-muted mt-4 text-sm">API health path: {healthPath()}</p>
      {props.children}
    </main>
  )
}
