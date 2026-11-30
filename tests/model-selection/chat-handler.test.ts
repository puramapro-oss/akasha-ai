import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { APIError } from '@anthropic-ai/sdk/core/error'

const fixture = vi.hoisted(() => ({
  plan: 'free', authenticated: true, limited: false, dailyCount: 0,
  reads: [] as string[], writes: [] as string[], messageRows: [] as unknown[], usageCounts: [] as number[], stream: vi.fn(),
}))

vi.mock('@/lib/supabase-server', () => ({
  createServerSupabaseClient: async () => ({
    auth: { getUser: async () => ({ data: { user: fixture.authenticated ? { id: 'fixture-user' } : null } }) },
  }),
}))

vi.mock('@/lib/supabase', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      fixture.reads.push(table)
      const query = {
        select: () => query,
        eq: () => query,
        single: async () => ({ data: table === 'profiles' ? { plan: fixture.plan } : { id: 'fixture-conversation' } }),
        maybeSingle: async () => ({ data: { chat_count: fixture.dailyCount } }),
        insert: (payload: unknown) => {
          fixture.writes.push(`insert:${table}`)
          if (table === 'messages') fixture.messageRows.push(payload)
          return query
        },
        update: (payload: { chat_count: number }) => {
          fixture.writes.push(`update:${table}`)
          if (table === 'usage_daily') fixture.usageCounts.push(payload.chat_count)
          return query
        },
      }
      return query
    },
  }),
}))

vi.mock('@/lib/rate-limit', () => ({
  ratelimitCreative: { limit: async () => ({ success: !fixture.limited }) },
}))

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    static APIError = APIError
    messages = { stream: fixture.stream }
  },
}))

import { POST } from '../../src/app/api/chat/route'

beforeEach(() => {
  fixture.plan = 'free'
  fixture.dailyCount = 0
  fixture.authenticated = true
  fixture.limited = false
  fixture.reads.length = 0
  fixture.writes.length = 0
  fixture.messageRows.length = 0
  fixture.usageCounts.length = 0
  fixture.stream.mockReset().mockReturnValue([
    { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'pensée privée de test' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'réponse de test' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
  ])
  vi.stubEnv('ANTHROPIC_API_KEY', 'fixture')
  vi.stubGlobal('fetch', () => { throw new Error('Network is forbidden') })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function request(model?: unknown, effort?: unknown) {
  const body: Record<string, unknown> = { messages: [{ role: 'user', content: 'bonjour' }] }
  if (model !== undefined) body.model = model
  if (effort !== undefined) body.effort = effort
  const response = await POST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  }))
  return { response, text: await response.text() }
}

describe('chat model admission', () => {
  for (const model of ['', 'unknown', '__proto__', 'constructor', 'AKASHA-OPUS', 'akasha-opus ']) {
    it(`refuses ${JSON.stringify(model)} before business writes, daily quota debit or provider`, async () => {
      const { response, text } = await request(model)
      expect(response.status).toBe(400)
      expect(JSON.parse(text).code).toBe('INVALID_MODEL')
      expect(fixture.reads).toEqual([])
      expect(fixture.writes).toEqual([])
      expect(fixture.stream).not.toHaveBeenCalled()
    })
  }

  it('refuses Opus/free before messages and daily usage are touched', async () => {
    const { response, text } = await request('akasha-opus')
    expect(response.status).toBe(403)
    expect(JSON.parse(text).code).toBe('MODEL_UNAVAILABLE')
    expect(fixture.reads).toEqual(['profiles'])
    expect(fixture.writes).toEqual([])
    expect(fixture.stream).not.toHaveBeenCalled()
  })

  for (const plan of ['automate', 'create', 'build', 'complete']) {
    it(`preserves existing Opus access for ${plan}`, async () => {
      fixture.plan = plan
      const { response, text } = await request('akasha-opus')
      expect(response.status).toBe(200)
      expect(text).toContain('réponse de test')
      expect(fixture.stream).toHaveBeenCalledOnce()
      expect(fixture.stream.mock.calls[0][0].model).toBe('claude-opus-4-7')
    })
  }

  it('preserves the API default when model is omitted', async () => {
    const { response } = await request()
    expect(response.status).toBe(200)
    expect(fixture.stream).toHaveBeenCalledOnce()
    expect(fixture.stream.mock.calls[0][0].model).toBe('claude-sonnet-4-6')
  })

  it('keeps explicit Haiku on a paid plan', async () => {
    fixture.plan = 'complete'
    const { response } = await request('akasha-haiku')
    expect(response.status).toBe(200)
    expect(fixture.stream).toHaveBeenCalledOnce()
    expect(fixture.stream.mock.calls[0][0].model).toBe('claude-haiku-4-5-20251001')
  })

  it('does not treat an unrecognised profile plan as Opus access', async () => {
    fixture.plan = 'unknown'
    const { response } = await request('akasha-opus')
    expect(response.status).toBe(403)
    expect(fixture.stream).not.toHaveBeenCalled()
    expect(fixture.writes).toEqual([])
  })

  it('preserves authentication before any model work', async () => {
    fixture.authenticated = false
    const { response } = await request('akasha-sonnet')
    expect(response.status).toBe(401)
    expect(fixture.reads).toEqual([])
    expect(fixture.stream).not.toHaveBeenCalled()
  })

  it('preserves the existing rate limiter', async () => {
    fixture.limited = true
    const { response } = await request('akasha-sonnet')
    expect(response.status).toBe(429)
    expect(fixture.reads).toEqual([])
    expect(fixture.stream).not.toHaveBeenCalled()
  })

  it('rejects non-string model input', async () => {
    const { response } = await request({ model: 'akasha-sonnet' })
    expect(response.status).toBe(400)
    expect(fixture.writes).toEqual([])
    expect(fixture.stream).not.toHaveBeenCalled()
  })
})

describe('optional Claude effort through POST /api/chat', () => {
  it.each([
    { alias: 'akasha-sonnet', model: 'claude-sonnet-4-6', plan: 'free', maxTokens: 2048 },
    { alias: 'akasha-opus', model: 'claude-opus-4-7', plan: 'automate', maxTokens: 4096 },
    { alias: 'akasha-opus', model: 'claude-opus-4-7', plan: 'complete', maxTokens: 16384 },
  ])('sends high effort to $model with the $plan token limit', async ({ alias, model, plan, maxTokens }) => {
    fixture.plan = plan
    const { response, text } = await request(alias, 'high')
    expect(response.status).toBe(200)
    expect(fixture.stream).toHaveBeenCalledOnce()
    const [params, options] = fixture.stream.mock.calls[0]
    expect(params).toMatchObject({
      model, max_tokens: maxTokens, thinking: { type: 'adaptive', display: 'omitted' }, output_config: { effort: 'high' },
    })
    expect(options.maxRetries).toBe(0)
    expect(fixture.usageCounts).toEqual([1])
    expect(text).toContain('réponse de test')
    expect(text).not.toContain('pensée privée de test')
    expect(fixture.messageRows).toContainEqual(expect.objectContaining({
      role: 'assistant', content: 'réponse de test',
    }))
    expect(JSON.stringify(fixture.messageRows)).not.toContain('pensée privée de test')
  })

  it('omits reasoning overrides on a legacy request', async () => {
    const { response } = await request('akasha-sonnet')
    expect(response.status).toBe(200)
    expect(fixture.stream).toHaveBeenCalledOnce()
    const [params] = fixture.stream.mock.calls[0]
    expect(params).toMatchObject({ model: 'claude-sonnet-4-6', max_tokens: 2048 })
    expect(params).not.toHaveProperty('thinking')
    expect(params).not.toHaveProperty('output_config')
  })

  it.each([
    { model: 'akasha-haiku', effort: 'high', status: 400 },
    { model: undefined, effort: 'high', status: 400 },
    { model: 'akasha-sonnet', effort: 'max', status: 400 },
    { model: 'akasha-sonnet', effort: null, status: 400 },
    { model: 'akasha-sonnet', effort: { level: 'high' }, status: 400 },
    { model: 'akasha-opus', effort: 'high', status: 403 },
  ])('rejects $model with effort $effort before recording usage or contacting the provider', async ({ model, effort, status }) => {
    const { response } = await request(model, effort)
    expect(response.status).toBe(status)
    expect(fixture.writes).toEqual([])
    expect(fixture.stream).not.toHaveBeenCalled()
  })

  it('rejects an exhausted daily allowance before sending the high-effort request', async () => {
    fixture.dailyCount = 10
    const { response, text } = await request('akasha-sonnet', 'high')
    expect(response.status).toBe(429)
    expect(JSON.parse(text).code).toBe('quota_exceeded')
    expect(fixture.writes).toEqual([])
    expect(fixture.stream).not.toHaveBeenCalled()
  })

  it('reports an exhausted output budget and keeps the original charge after private thinking only', async () => {
    fixture.stream.mockReturnValueOnce([
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'pensée privée de test' } },
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' } },
      { type: 'message_stop' },
    ])
    const { response, text } = await request('akasha-sonnet', 'high')
    expect(response.status).toBe(200)
    expect(text).toContain('"code":"output_limit"')
    expect(text).not.toContain('pensée privée de test')
    expect(fixture.stream).toHaveBeenCalledOnce()
    expect(fixture.usageCounts).toEqual([1])
    expect(fixture.messageRows).not.toContainEqual(expect.objectContaining({ role: 'assistant' }))
  })

  it('keeps one charge and one attempt after an ambiguous failure in the submitted stream', async () => {
    fixture.stream.mockImplementationOnce(async function* () {
      yield { type: 'message_start' }
      throw new Error('upstream connection lost')
    })
    const { text } = await request('akasha-sonnet', 'high')
    expect(text).toContain('"code":"upstream"')
    expect(fixture.stream).toHaveBeenCalledOnce()
    const [params, options] = fixture.stream.mock.calls[0]
    expect(params.output_config).toEqual({ effort: 'high' })
    expect(options.maxRetries).toBe(0)
    expect(fixture.usageCounts).toEqual([1])
    expect(fixture.messageRows).not.toContainEqual(expect.objectContaining({ role: 'assistant' }))
  })

  it('releases the reservation after a confirmed provider refusal before any stream event', async () => {
    fixture.stream.mockImplementationOnce(async function* () {
      throw new APIError(429, {}, 'fixture rate limit', new Headers())
    })
    const { text } = await request('akasha-sonnet', 'high')
    expect(text).toContain('"code":"upstream"')
    expect(fixture.stream).toHaveBeenCalledOnce()
    expect(fixture.stream.mock.calls[0][1].maxRetries).toBe(0)
    expect(fixture.usageCounts).toEqual([1, 0])
  })
})
