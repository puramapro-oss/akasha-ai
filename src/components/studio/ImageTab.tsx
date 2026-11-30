'use client'

import { useState, useCallback } from 'react'
import { Image as ImageIcon, Loader2, Download } from 'lucide-react'
import { toast } from 'sonner'
import Card from '@/components/ui/Card'
import Button from '@/components/ui/Button'
import Skeleton from '@/components/ui/Skeleton'
import EmptyState from '@/components/ui/EmptyState'
import { cn } from '@/lib/utils'
import { createClient } from '@/lib/supabase'
import { useAuth } from '@/hooks/useAuth'
import { useAsyncResource } from '@/hooks/useAsyncResource'
import type { Generation } from './types'
import { FLUX_MODEL_ID, IMAGE_MODELS, resolveImageModel } from '@/lib/studio-image-models'

interface ImageTabProps {
  modelId: string | null | undefined
  fluxConfigured: boolean
  onSelect: (id: string) => void
}

function historyImageUrl(url: string | null) {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.hostname !== 'image.pollinations.ai' ? parsed.href : null
  } catch {
    return null
  }
}

export default function ImageTab(props: ImageTabProps) {
  const auth = useAuth()
  return <ImageTabContent key={auth.user?.id ?? 'signed-out'} userId={auth.user?.id ?? null} {...props} />
}
function ImageTabContent({ userId, modelId, fluxConfigured, onSelect }: ImageTabProps & { userId: string | null }) {
  const [prompt, setPrompt] = useState('')
  const model = resolveImageModel(modelId)
  const unavailable = model
    ? model.unavailableReason ?? (fluxConfigured ? null : 'La connexion à Replicate est indisponible.')
    : 'Ce lien désigne un modèle image inconnu ou ambigu. Choisis un modèle dans la liste.'
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<{ url: string; modelId: string } | null>(null)
  const resultUrl = result && result.modelId === model?.id ? result.url : null
  const [supabase] = useState(createClient)
  const readHistory = useCallback(async (signal: AbortSignal) => {
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    signal.throwIfAborted()
    if (authError || !user || user.id !== userId) throw new Error('Session indisponible')
    const { data, error } = await supabase.from('generations').select('*')
      .eq('user_id', user.id).eq('type', 'image').order('created_at', { ascending: false })
      .limit(12).abortSignal(signal)
    if (error) throw new Error('Impossible de charger les images')
    return (data ?? []) as Generation[]
  }, [supabase, userId])
  const { data: history, loading: historyLoading, error, refetch: fetchHistory, isCurrent } =
    useAsyncResource(userId, readHistory, [] as Generation[])

  const handleGenerate = async () => {
    if (!isCurrent() || loading || !model || unavailable) return
    if (!prompt.trim()) { toast.error('Entre un prompt'); return }
    setLoading(true)
    setResult(null)
    try {
      const res = await fetch('/api/generate/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, model: model.id }),
      })
      const data = (await res.json()) as { url?: string; model?: string; provider_model?: string; provider?: string; error?: string }
      if (!isCurrent()) return
      if (!res.ok || data.error) {
        toast.error(data.error ?? 'Erreur de generation')
        return
      }
      if (!data.url || data.model !== model.id || data.provider !== 'replicate' || data.provider_model !== FLUX_MODEL_ID) {
        toast.error("Le fournisseur n’a pas confirmé le modèle et l’image demandés.")
        return
      }
      setResult({ url: data.url, modelId: model.id })
      toast.success('Image générée !')
      fetchHistory()
    } catch {
      if (!isCurrent()) return
      toast.error('Service temporairement indisponible')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {error && <div role="alert">{error.message} <button onClick={() => void fetchHistory()}>Réessayer</button></div>}
      <Card className="p-6">
        <h2 className="mb-4 text-base font-semibold text-[var(--text-primary)]">Générer une image</h2>

        {/* Model selector */}
        <div className="mb-4 flex flex-wrap gap-2">
          {IMAGE_MODELS.map(m => (
            <button
              key={m.id}
              type="button"
              disabled={loading}
              aria-pressed={m.id === model?.id}
              onClick={() => onSelect(m.id)}
              className={cn(
                'flex items-center gap-2 rounded-xl px-3 py-1.5 text-sm transition-all',
                m.id === model?.id
                  ? 'bg-[var(--cyan)]/20 text-[var(--cyan)] ring-1 ring-[var(--cyan)]/40'
                  : !m.unavailableReason && fluxConfigured
                  ? 'bg-white/5 text-[var(--text-secondary)] hover:bg-white/10'
                  : 'bg-white/5 text-[var(--text-muted)]'
              )}
            >
              {m.label}
              {(m.unavailableReason || !fluxConfigured) && <span className="text-xs">Indisponible</span>}
            </button>
          ))}
        </div>

        {unavailable && <p role="status" className="mb-4 text-sm text-[var(--text-secondary)]">{unavailable}</p>}

        {/* Prompt */}
        <textarea aria-label="Description de l’image"
          data-testid="studio-image-prompt"
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          placeholder="Une aquarelle de Paris au coucher du soleil, aux couleurs vives…"
          rows={3}
          className="mb-4 w-full resize-none rounded-xl border border-[var(--border)] bg-white/5 px-4 py-3 text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none transition focus:border-[var(--cyan)]/50 focus:ring-1 focus:ring-[var(--cyan)]/20"
        />

        <Button
          data-testid="studio-image-generate"
          onClick={handleGenerate}
          disabled={loading || !userId || !prompt.trim() || Boolean(unavailable)}
          className="w-full"
        >
          {loading ? (
            <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Génération en cours…</>
          ) : (
            <><ImageIcon className="mr-2 h-4 w-4" /> Générer l’image</>
          )}
        </Button>
      </Card>

      {/* Result */}
      {loading && (
        <Card className="p-6">
          <Skeleton className="h-64 w-full rounded-xl" />
        </Card>
      )}
      {resultUrl && !loading && (
        <Card className="p-6">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Image générée avec {model?.label} via Replicate</h3>
            <a
              href={resultUrl}
              download="image-akasha.png"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs text-[var(--text-secondary)] transition hover:bg-white/20"
            >
              <Download className="h-3.5 w-3.5" /> Télécharger
            </a>
          </div>
          <p className="mb-3 text-sm text-[var(--text-secondary)]">
            Télécharge l’image pour la conserver. Par défaut, Replicate supprime les fichiers après une heure.
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={resultUrl}
            alt="Image générée"
            className="w-full rounded-xl object-cover"
          />
        </Card>
      )}

      {/* History */}
      <Card className="p-6">
        <h3 className="mb-4 text-sm font-semibold text-[var(--text-primary)]">Historique</h3>
        {historyLoading ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[...Array(6)].map((_, i) => <Skeleton key={i} className="aspect-video w-full rounded-xl" />)}
          </div>
        ) : history.length === 0 ? (
          <EmptyState
            icon={<ImageIcon className="h-10 w-10" />}
            title="Aucune image generee"
            description="Tes generations apparaitront ici"
          />
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {history.map(gen => {
              const url = historyImageUrl(gen.result_url)
              return (
                <div key={gen.id} className="group relative overflow-hidden rounded-xl">
                  {url ? (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={url}
                        alt={gen.prompt}
                        className="aspect-video w-full object-cover transition group-hover:scale-105"
                      />
                      <div className="absolute inset-0 flex items-end bg-gradient-to-t from-black/60 to-transparent p-2 opacity-0 transition group-hover:opacity-100">
                        <p className="line-clamp-2 text-xs text-white">{gen.prompt}</p>
                      </div>
                    </>
                  ) : (
                    <div className="flex aspect-video flex-col items-center justify-center rounded-xl bg-white/5 p-2">
                      <ImageIcon className="h-8 w-8 text-[var(--text-muted)]" />
                      <p className="line-clamp-2 text-sm">{gen.prompt}</p>
                      <span className="text-xs">Aperçu indisponible</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </Card>
    </div>
  )
}
