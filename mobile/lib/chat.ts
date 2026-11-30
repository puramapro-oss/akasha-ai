import { ChatStreamError, readChatStream, type ChatStreamEvent } from '../../src/lib/chat-stream'

export { ChatStreamError }
export interface ChatTurn { role: 'user' | 'assistant'; content: string }
interface ChatRequest {
  appUrl?: string
  accessToken: string
  model: string
  conversationId?: string
  messages: ChatTurn[]
  signal: AbortSignal
  onEvent: (event: ChatStreamEvent) => void
}

type ChatFetch = (url: string, init: {
  method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal
  redirect: 'error'; credentials: 'omit'
}) => Promise<Pick<Response, 'ok' | 'status' | 'body' | 'headers' | 'json'>>

export async function sendMobileChat(request: ChatRequest, fetchChat: ChatFetch) {
  const { accessToken, messages, model, conversationId, signal, onEvent } = request
  if (!accessToken) throw new ChatStreamError('Connecte-toi pour discuter avec AKASHA.')
  let endpoint: URL
  try {
    endpoint = new URL('/api/chat', request.appUrl ?? '')
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
    if (endpoint.username || endpoint.password || (endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:'))) {
      throw new Error('Invalid origin')
    }
  } catch {
    throw new ChatStreamError('L’adresse du service de chat est mal configurée.')
  }
  const response = await fetchChat(endpoint.href, {
    method: 'POST', credentials: 'omit', redirect: 'error', signal,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ model, conversationId, messages }),
  })
  if (!response.ok) {
    let message = `Le service de chat a refusé la demande (${response.status}).`
    try {
      const details = await response.json()
      if (typeof details?.error === 'string' && details.error) message = details.error.slice(0, 500)
    } catch { /* The server can return an empty error response. */ }
    throw new ChatStreamError(message)
  }
  const body = response.body
  if (!body || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
    if (body) void body.cancel().catch(() => undefined)
    throw new ChatStreamError('Le serveur a renvoyé un format de réponse inattendu.')
  }
  let hasText = false
  await readChatStream(body, signal, event => {
    if (event.text) hasText = true
    onEvent(event)
  })
  if (!hasText) throw new ChatStreamError('Le modèle n’a renvoyé aucun texte.')
}
