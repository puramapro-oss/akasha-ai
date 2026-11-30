import { NextResponse, type NextRequest } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { createServiceClient } from '@/lib/supabase'
import { SUPER_ADMIN_EMAIL } from '@/lib/constants'
import { FLUX_MODEL_ID, resolveImageModel } from '@/lib/studio-image-models'
import { setTimeout as delay } from 'node:timers/promises'

export const runtime = 'nodejs'
export const maxDuration = 120

const ASPECT_RATIOS = new Map([
  ['1024x1024', '1:1'], ['1792x1024', '16:9'], ['1024x1792', '9:16'],
])

interface ReplicatePrediction {
  id: string
  status: string
  model: string
  version?: string
  output?: string | string[] | null
}

async function generateWithFlux(prompt: string, token: string, aspectRatio: string, signal: AbortSignal) {
  const headers = { Authorization: `Bearer ${token}` }
  const api = 'https://api.replicate.com/v1'
  const response = await fetch(`${api}/models/${FLUX_MODEL_ID}/predictions`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'wait=60', 'Cancel-After': '90s' },
    body: JSON.stringify({ input: { prompt, aspect_ratio: aspectRatio } }),
    redirect: 'error',
    signal,
  })
  if (!response.ok) throw new Error(`Replicate HTTP ${response.status}`)
  let prediction = (await response.json()) as ReplicatePrediction
  const predictionId = prediction.id
  if (typeof predictionId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(predictionId) || prediction.model !== FLUX_MODEL_ID) {
    throw new Error('Replicate identity mismatch')
  }
  while (prediction.status === 'starting' || prediction.status === 'processing') {
    await delay(2000, undefined, { signal })
    const poll = await fetch(`${api}/predictions/${encodeURIComponent(predictionId)}`, {
      headers, redirect: 'error', signal,
    })
    if (!poll.ok) throw new Error(`Replicate HTTP ${poll.status}`)
    prediction = (await poll.json()) as ReplicatePrediction
    if (prediction.id !== predictionId || prediction.model !== FLUX_MODEL_ID) throw new Error('Replicate identity mismatch')
  }
  if (prediction.status !== 'succeeded') throw new Error('Replicate prediction incomplete')
  const output = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output
  if (typeof output !== 'string' || !URL.canParse(output) || new URL(output).protocol !== 'https:') {
    throw new Error('Replicate image URL missing')
  }
  return { url: output, provider_model: prediction.model, provider_prediction_id: predictionId, provider_version: prediction.version }
}

async function incrementUsage(service: ReturnType<typeof createServiceClient>, userId: string): Promise<void> {
  const today = new Date().toISOString().split('T')[0]
  const { data: existing } = await service
    .from('usage_daily')
    .select('image_count')
    .eq('user_id', userId)
    .eq('date', today)
    .maybeSingle()

  if (existing) {
    await service
      .from('usage_daily')
      .update({ image_count: (existing.image_count ?? 0) + 1 })
      .eq('user_id', userId)
      .eq('date', today)
  } else {
    await service.from('usage_daily').insert({ user_id: userId, date: today, image_count: 1 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.prompt !== 'string' || !body.prompt.trim()) {
      return NextResponse.json({ error: 'Prompt requis' }, { status: 400 })
    }
    const prompt = body.prompt.trim()
    const model = resolveImageModel(body.model)
    if (!model) return NextResponse.json({ error: 'Modèle image inconnu' }, { status: 400 })
    if (model.unavailableReason) {
      return NextResponse.json({ error: model.unavailableReason, model: model.id }, { status: 410 })
    }
    const token = process.env.REPLICATE_API_TOKEN?.trim()
    if (!token) {
      return NextResponse.json({ error: 'FLUX 1.1 Pro est indisponible sur ce serveur.', model: model.id }, { status: 503 })
    }
    const aspectRatio = body.size === undefined ? '16:9' : ASPECT_RATIOS.get(body.size)
    if (!aspectRatio) return NextResponse.json({ error: 'Format image inconnu' }, { status: 400 })

    const service = createServiceClient()
    const { data: profile } = await service
      .from('profiles')
      .select('email')
      .eq('id', user.id)
      .single()
    const isSuperAdmin = profile?.email === SUPER_ADMIN_EMAIL

    // Quota check
    if (!isSuperAdmin) {
      const today = new Date().toISOString().split('T')[0]
      const { data: usage, error: usageError } = await service
        .from('usage_daily')
        .select('image_count')
        .eq('user_id', user.id)
        .eq('date', today)
        .maybeSingle()
      if (usageError) return NextResponse.json({ error: 'Quota indisponible' }, { status: 503 })
      const used = usage?.image_count ?? 0
      if (used >= 20) {
        return NextResponse.json({ error: 'Quota journalier atteint (20 images/jour)' }, { status: 429 })
      }
    }

    let result: Awaited<ReturnType<typeof generateWithFlux>>
    try {
      const signal = AbortSignal.any([req.signal, AbortSignal.timeout(100_000)])
      result = await generateWithFlux(prompt, token, aspectRatio, signal)
    } catch {
      return NextResponse.json({ error: 'FLUX 1.1 Pro n’a pas fourni d’image.', model: model.id }, { status: 503 })
    }
    const { url: resultUrl, ...providerReceipt } = result
    const provenance = { model: model.id, provider: 'replicate', ...providerReceipt }

    // Save generation
    const { data: gen } = await service
      .from('generations')
      .insert({
        user_id: user.id,
        type: 'image',
        prompt,
        model: model.id,
        result_url: resultUrl,
        metadata: { ...provenance, aspect_ratio: aspectRatio, requested_size: body.size },
      })
      .select('id')
      .single()

    // Increment usage
    if (!isSuperAdmin) {
      await incrementUsage(service, user.id)
    }

    return NextResponse.json({ url: resultUrl, id: gen?.id ?? '', ...provenance })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Server error'
    console.error('[generate/image] unexpected:', msg)
    return NextResponse.json({ error: 'Service temporairement indisponible, reessaie dans quelques instants' }, { status: 503 })
  }
}
