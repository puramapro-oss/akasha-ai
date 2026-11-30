import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'
import { FLUX_MODEL_ID } from '@/lib/studio-image-models'

const fakes = vi.hoisted(() => ({
  user: { id: 'alice' } as { id: string } | null,
  daily: { data: { image_count: 0 }, error: null as string | null },
  save: vi.fn(),
  service: vi.fn(),
  fetch: vi.fn<typeof fetch>(),
}))
vi.mock('@/lib/supabase-server', () => ({ createServerSupabaseClient: () => ({
  auth: { getUser: () => ({ data: { user: fakes.user } }) },
}) }))
vi.mock('@/lib/supabase', () => ({ createServiceClient: () => ({ from: fakes.service }) }))
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn().mockResolvedValue(undefined) }))

const endpoint = `https://api.replicate.com/v1/models/${FLUX_MODEL_ID}/predictions`
const image = 'https://replicate.delivery/test/image.webp'
function send(body: unknown) {
  return POST(new NextRequest('https://studio.test/api/generate/image', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))
}

describe('identité du modèle image', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fakes.user = { id: 'alice' }
    fakes.daily = { data: { image_count: 0 }, error: null }
    vi.stubEnv('REPLICATE_API_TOKEN', 'fixture-offline')
    vi.stubGlobal('fetch', fakes.fetch.mockReset())
    fakes.service.mockImplementation((table: string) => {
      const chain = {
        eq: () => chain,
        select: () => chain,
        update: () => chain,
        insert: (row: unknown) => { fakes.save(table, row); return chain },
        maybeSingle: () => fakes.daily,
        single: () => ({ data: table === 'profiles' ? { email: 'alice@example.test' } : { id: 'g1' } }),
      }
      return chain
    })
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

  it.each(['dalle', 'imagen'])('conserve l’alias indisponible %s, sans transmettre le prompt', async model => {
    const response = await send({ prompt: 'bonjour', model })
    expect(response.status).toBe(410)
    expect(await response.json()).toMatchObject({ model, error: expect.any(String) })
    expect(fakes.fetch).not.toHaveBeenCalled()
    expect(fakes.service).not.toHaveBeenCalled()
  })
  it.each(['inconnu', '', null, {}, 2])('refuse la valeur inconnue %j', async model => {
    expect((await send({ prompt: 'bonjour', model })).status).toBe(400)
    expect(fakes.fetch).not.toHaveBeenCalled()
  })
  it('refuse le prompt sans session avant tout appel', async () => {
    fakes.user = null
    expect((await send({ prompt: 'bonjour', model: 'flux' })).status).toBe(401)
    expect(fakes.fetch).not.toHaveBeenCalled()
  })
  it('signale FLUX indisponible si le fournisseur manque', async () => {
    vi.stubEnv('REPLICATE_API_TOKEN', ' ')
    expect((await send({ prompt: 'bonjour', model: 'flux' })).status).toBe(503)
    expect(fakes.fetch).not.toHaveBeenCalled()
  })
  it.each([['flux', '1024x1024', '1:1'], [undefined, undefined, '16:9']])('appelle et consigne précisément FLUX (%s, %s)', async (model, size, ratio) => {
    fakes.fetch.mockResolvedValue(Response.json({ id: 'test', model: FLUX_MODEL_ID, version: 'test-version', status: 'succeeded', output: image }))
    const response = await send({ prompt: ' image ', model, size })
    expect(response.status).toBe(200)
    const receipt = { model: 'flux', provider: 'replicate', provider_model: FLUX_MODEL_ID, provider_prediction_id: 'test', provider_version: 'test-version' }
    expect(await response.json()).toMatchObject({ ...receipt, id: 'g1', url: image })
    expect(fakes.fetch).toHaveBeenCalledTimes(1)
    const [url, options] = fakes.fetch.mock.calls[0]
    expect(url).toBe(endpoint)
    expect(JSON.parse(String(options?.body))).toEqual({ input: { prompt: 'image', aspect_ratio: ratio } })
    expect(fakes.save).toHaveBeenCalledWith('generations', expect.objectContaining({ model: 'flux', result_url: image,
      metadata: expect.objectContaining({ ...receipt, aspect_ratio: ratio }),
    }))
  })
  it('interroge la même prédiction en attente sur l’origine de Replicate', async () => {
    fakes.fetch.mockResolvedValueOnce(Response.json({ id: 'p123', model: FLUX_MODEL_ID, status: 'processing', urls: { get: 'https://wrong.example/p123' } }))
      .mockResolvedValueOnce(Response.json({ id: 'p123', model: FLUX_MODEL_ID, status: 'succeeded', output: [image] }))
    expect((await send({ prompt: 'bonjour' })).status).toBe(200)
    expect(fakes.fetch.mock.calls.map(([url]) => url)).toEqual([endpoint, 'https://api.replicate.com/v1/predictions/p123'])
  })
  it.each([Response.json({}, { status: 429 }), Response.json({ id: 'p', model: FLUX_MODEL_ID, status: 'failed' }),
    Response.json({ id: 'p', model: FLUX_MODEL_ID, status: 'succeeded', output: [] }), Response.json({ id: 'p', model: FLUX_MODEL_ID, status: 'succeeded', output: 'data:text/plain,test' }),
    Response.json({ id: 'p', model: 'other/model', status: 'succeeded', output: image }),
    Response.json({ id: 'p', status: 'succeeded', output: image })])('ne substitue ni ne comptabilise une réponse fournisseur invalide', async response => {
    fakes.fetch.mockResolvedValue(response)
    expect((await send({ prompt: 'bonjour', model: 'flux' })).status).toBe(503)
    expect(fakes.fetch.mock.calls.map(([url]) => url)).toEqual([endpoint])
    expect(fakes.save).not.toHaveBeenCalled()
  })
  it('ne consomme aucun crédit au-delà du quota ou si sa lecture échoue', async () => {
    fakes.daily.data.image_count = 20
    expect((await send({ prompt: 'test' })).status).toBe(429)
    fakes.daily.error = 'test'
    expect((await send({ prompt: 'test' })).status).toBe(503)
    expect(fakes.fetch).not.toHaveBeenCalled()
  })
})
