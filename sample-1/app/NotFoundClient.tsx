'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import AgendaDetailPageClient from './agenda/[id]/AgendaDetailPageClient'
import { IS_STATIC_EXPORT } from '@/lib/static-deployment'

// In the static build, agenda pages are pre-rendered only up to a fixed id.
// For a newer agenda, the host serves this 404 page at /agenda/<id>; read the id
// from the browser URL and show the agenda anyway.
export default function NotFoundClient() {
  const [agendaId, setAgendaId] = useState<number | null>(null)
  const [checked, setChecked] = useState(!IS_STATIC_EXPORT)

  useEffect(() => {
    if (!IS_STATIC_EXPORT) return
    const match = window.location.pathname.match(/^\/agenda\/(\d+)\/?$/)
    if (match) setAgendaId(Number(match[1]))
    setChecked(true)
  }, [])

  if (agendaId !== null) return <AgendaDetailPageClient agendaId={agendaId} />
  if (!checked) return null

  return (
    <div className="container mx-auto px-4 py-16 text-center">
      <p className="text-xl font-semibold text-gray-800">404 - Page Not Found</p>
      <p className="text-gray-600 mt-2">The page you are looking for does not exist.</p>
      <Link href="/" className="text-blue-600 hover:underline mt-4 inline-block">
        Go to home
      </Link>
    </div>
  )
}
