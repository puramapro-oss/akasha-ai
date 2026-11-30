import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  where: vi.fn(),
  key: vi.fn(),
  ask: vi.fn(),
  saveKey: vi.fn(),
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      if (table !== 'api_keys') return { insert: vi.fn(), upsert: vi.fn() }
      const query = {
        eq: (field: string, value: unknown) => { mocks.where(field, value); return query },
        maybeSingle: mocks.key,
      }
      return { select: () => query }
    },
  }),
}))
vi.mock('next/headers', () => ({ cookies: async () => ({ getAll: () => [] }) }))
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'owner-1' } } }) },
    from: () => ({
      update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
      insert: mocks.saveKey,
    }),
  }),
}))
vi.mock('@purama/smarana', () => ({ smarana: { ask: mocks.ask } }))

import { POST } from './route'
import { POST as issueKey } from '../../admin/api-keys/generate/route'

const credential = 'akasha_live_' + '01'.repeat(24)
function request(value: string) {
  return new NextRequest('https://fixture.invalid/api/v1/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${value}` },
    body: JSON.stringify({ message: 'Bonjour' }),
  })
}

afterEach(() => vi.resetAllMocks())

describe('public API key verification', () => {
  it('uses the issuance digest and active flag before attributing usage to its owner', async () => {
    mocks.key.mockResolvedValue({ data: { id: 'key-1', user_id: 'owner-1' }, error: null })
    mocks.ask.mockResolvedValue({ text: 'réponse simulée', model: 'fixture' })
    mocks.saveKey.mockResolvedValue({ error: null })
    const issued = await issueKey()
    expect(issued.status).toBe(200)
    const { key } = await issued.json()
    const { key_hash: issuedDigest } = mocks.saveKey.mock.calls[0][0]
    const response = await POST(request(key))
    expect(mocks.where.mock.calls).toEqual([['key_hash', issuedDigest], ['is_active', true]])
    expect(mocks.ask).toHaveBeenCalledOnce()
    expect(mocks.ask.mock.calls[0][0].userId).toBe('owner-1')
    expect(response.status).toBe(200)
  })

  it('rejects an unsupported credential format before looking up keys', async () => {
    expect((await POST(request('fixture-legacy-display-value'))).status).toBe(401)
    expect(mocks.key).not.toHaveBeenCalled()
    expect(mocks.ask).not.toHaveBeenCalled()
  })

  it.each([
    { data: null, error: null, status: 401 },
    { data: { id: 'ownerless', user_id: null }, error: null, status: 401 },
    { data: null, error: { message: 'fixture storage failure' }, status: 503 },
  ])('stops before inference when lookup returns $status', async ({ data, error, status }) => {
    mocks.key.mockResolvedValue({ data, error })
    const response = await POST(request(credential))
    expect(response.status).toBe(status)
    expect(await response.text()).not.toContain('fixture storage failure')
    expect(mocks.ask).not.toHaveBeenCalled()
  })
})
