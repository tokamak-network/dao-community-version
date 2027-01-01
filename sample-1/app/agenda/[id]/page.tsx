import AgendaDetailPageClient from './AgendaDetailPageClient'

const isStaticExport = process.env.NEXT_PUBLIC_STATIC_EXPORT === 'true'

// In the static build (output: 'export') every dynamic route must be listed at build time.
// We pre-render agenda ids 0..STATIC_AGENDA_ID_MAX (default 199). Ids above that still work:
// the static 404 page (app/not-found.tsx) detects /agenda/<id> and renders the same view.
// In the normal server build nothing is pre-rendered, so behaviour is unchanged.
export function generateStaticParams() {
  if (!isStaticExport) return []
  const max = Number(process.env.STATIC_AGENDA_ID_MAX || '199')
  return Array.from({ length: max + 1 }, (_, i) => ({ id: String(i) }))
}

export default function AgendaDetailPage({ params }: { params: { id: string } }) {
  return <AgendaDetailPageClient agendaId={Number(params.id)} />
}
