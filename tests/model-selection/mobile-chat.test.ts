import { describe, it, expect, vi } from 'vitest'
import { sendMobileChat } from '../../src/lib/mobile-chat'

const input = () => ({ appUrl: 'https://akasha.example.invalid', accessToken: 'synthetic-token', model: 'akasha-sonnet',
  messages: [{ role: 'user' as const, content: 'Bonjour' }], signal: new AbortController().signal, onEvent: vi.fn() })

function events(body: string) { return new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }) }

describe('mobile chat response handling', () => {
  it.each([401, 403, 429])('displays the service refusal for HTTP %i', async status => {
    const fetch = vi.fn(async () => Response.json({ error: `Accès refusé (${status})` }, { status }))
    await expect(sendMobileChat(input(), fetch)).rejects.toThrow(`Accès refusé (${status})`)
    expect(fetch).toHaveBeenCalledOnce()
  })
  it.each([
    [events('data: {"text":"début"}\n\n'), 'interrompue'],
    [events('data: [DONE]\n\n'), 'aucun texte'],
    [Response.json({ content: 'forme inattendue' }), 'format'],
  ])('refuses incomplete or incompatible success responses', async (response, reason) => {
    await expect(sendMobileChat(input(), async () => response as Response)).rejects.toThrow(reason as string)
  })
  it.each([undefined, 'http://example.invalid', 'https://a:b@example.invalid'])('protects the session when the app URL is invalid', async appUrl => {
    const fetch = vi.fn()
    await expect(sendMobileChat({ ...input(), appUrl }, fetch)).rejects.toThrow('mal configurée')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('requires a session before any network call', async () => {
    const fetch = vi.fn()
    await expect(sendMobileChat({ ...input(), accessToken: '' }, fetch)).rejects.toThrow('Connecte-toi')
    expect(fetch).not.toHaveBeenCalled()
  })
})
