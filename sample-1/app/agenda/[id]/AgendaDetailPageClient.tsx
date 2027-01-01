'use client'
import { useEffect, useState, useRef } from 'react'
import { useCombinedDAOContext } from '@/contexts/CombinedDAOContext'
import { AgendaWithMetadata } from '@/types/agenda'
import Layout from '@/components/layout/Layout'
import AgendaDetail from '@/components/agenda/AgendaDetail'

export default function AgendaDetailPageClient({ agendaId }: { agendaId: number }) {
  const {
    getAgenda,
    updateAgendaCalldata,
    getTransactionData,
    agendas: listAgendas,
    hasMetadata,
    refreshAgendaWithoutCache,
  } = useCombinedDAOContext()
  const [localAgenda, setLocalAgenda] = useState<AgendaWithMetadata | null>(null)
  const [isLoadingLocal, setIsLoadingLocal] = useState(true)
  const [localStatusMessage, setLocalStatusMessage] = useState('')
  const isFirstRender = useRef(true)
  const metadataRetryDone = useRef(false)

  if (!Number.isInteger(agendaId) || agendaId < 0) return null

  const fetchAgendaFromContract = async () => {
    setIsLoadingLocal(true)
    setLocalStatusMessage('Loading agenda details...')
    try {
      const agenda = await getAgenda(agendaId)
      if (agenda) {
        // console.log('Agenda from context:', agenda)

        // If agenda has transaction but no creation calldata, fetch it
        if (agenda.transaction && !agenda.creationCalldata) {
          setLocalStatusMessage('Loading transaction details...')

          // Get calldata directly for immediate display
          const calldata = await getTransactionData(agenda.transaction)

          // Update local state immediately
          const updatedAgenda = {
            ...agenda,
            creationCalldata: calldata || undefined
          }
          setLocalAgenda(updatedAgenda)

          // Also update context in background (non-blocking)
          updateAgendaCalldata(agendaId).catch((err: unknown) =>
            console.warn('Background context update failed:', err)
          )
        } else {
          setLocalAgenda(agenda)
        }
      }
    } catch (err: unknown) {
      console.error('Error fetching agenda:', err)
      setLocalStatusMessage('Error loading agenda details')
    } finally {
      setIsLoadingLocal(false)
      setLocalStatusMessage('')
    }
  }

  useEffect(() => {
    if (!isFirstRender.current) return
    isFirstRender.current = false

    fetchAgendaFromContract()
  }, [agendaId])

  // When the page is opened directly (new tab, reload), the first read above runs before the
  // list of agendas that have metadata is loaded, so the metadata is skipped. Once that list is
  // ready, fill the metadata in:
  // 1) from the agenda list the context already loaded (no extra request), or
  // 2) if this agenda is not in the loaded list, by re-reading it once.
  useEffect(() => {
    if (!localAgenda || hasAgendaMetadata(localAgenda)) return
    if (!hasMetadata?.(agendaId)) return

    const fromList = listAgendas?.find((a: AgendaWithMetadata) => a.id === agendaId)
    if (fromList && hasAgendaMetadata(fromList)) {
      const merged = withMetadataFrom(localAgenda, fromList)
      setLocalAgenda(merged)
      if (merged.transaction && !merged.creationCalldata) {
        getTransactionData(merged.transaction)
          .then((calldata: string | null) => {
            if (calldata) setLocalAgenda(prev => (prev && prev.id === agendaId ? { ...prev, creationCalldata: calldata } : prev))
          })
          .catch((err: unknown) => console.warn('Failed to load creation calldata:', err))
      }
      return
    }

    if (!fromList && (listAgendas?.length ?? 0) > 0 && !metadataRetryDone.current && refreshAgendaWithoutCache) {
      metadataRetryDone.current = true
      refreshAgendaWithoutCache(agendaId)
        .then(async (agenda: AgendaWithMetadata | null) => {
          if (!agenda || !hasAgendaMetadata(agenda)) return
          let calldata = agenda.creationCalldata
          if (agenda.transaction && !calldata) calldata = (await getTransactionData(agenda.transaction)) || undefined
          setLocalAgenda({ ...agenda, creationCalldata: calldata })
        })
        .catch((err: unknown) => console.warn('Failed to reload agenda metadata:', err))
    }
  }, [agendaId, localAgenda, listAgendas, hasMetadata, refreshAgendaWithoutCache, getTransactionData])

  if (isLoadingLocal) {
    return (
      <Layout>
        <div className="container mx-auto px-4 py-8">
          <div className="flex flex-col items-center justify-center space-y-4">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500"></div>
            <div className="text-gray-600">
              {localStatusMessage || 'Loading agenda details...'}
            </div>
          </div>
        </div>
      </Layout>
    )
  }

  if (!localAgenda) {
    return (
      <Layout>
        <div className="container mx-auto px-4 py-8">
          <div className="text-center">
            <p className="text-xl font-semibold text-gray-800">
              Agenda Not Found
            </p>
            <p className="text-gray-600 mt-2">
              The requested agenda (ID: {agendaId}) could not be found.
            </p>
          </div>
        </div>
      </Layout>
    )
  }

  return (
    <Layout>
      <AgendaDetail agenda={localAgenda} />
    </Layout>
  )
}

// True when the agenda carries fields that only come from its metadata file.
function hasAgendaMetadata(agenda: AgendaWithMetadata): boolean {
  return Boolean(agenda.network || agenda.transaction || agenda.creator?.signature)
}

// Keep the on-chain fields of `base` and take the metadata fields from `source`.
function withMetadataFrom(base: AgendaWithMetadata, source: AgendaWithMetadata): AgendaWithMetadata {
  return {
    ...base,
    title: source.title,
    description: source.description,
    creator: source.creator,
    snapshotUrl: source.snapshotUrl,
    discourseUrl: source.discourseUrl,
    network: source.network,
    transaction: source.transaction,
    actions: source.actions,
    creationCalldata: base.creationCalldata ?? source.creationCalldata,
  }
}
