import 'server-only'
import { smarana } from '@purama/smarana'
import type { Plan } from '@/types'
import { AI_MODELS, canUseAkashaModel, supportsAkashaDeepThinking, type AkashaModelId } from '@/lib/constants'

export type ClaudeTier = 'fast' | 'main' | 'pro'

const TOKEN_LIMITS: Record<Plan, number> = {
  free: 2048,
  automate: 4096,
  create: 4096,
  build: 8192,
  complete: 16384,
}

const MODEL_MAP: Record<Plan, AkashaModelId> = {
  free: 'akasha-haiku',
  automate: 'akasha-sonnet',
  create: 'akasha-sonnet',
  build: 'akasha-sonnet',
  complete: 'akasha-sonnet',
}

export type AkashaModel = AkashaModelId

export function resolveModel(akashaModel: string | undefined, plan: Plan): string {
  const alias = akashaModel === undefined ? MODEL_MAP[plan] : akashaModel
  const model = AI_MODELS.find(entry => entry.id === alias)
  if (!model) throw new Error('Modèle inconnu. Choisis un modèle dans la liste.')
  if (!canUseAkashaModel(model.id, plan)) {
    throw new Error('Ce modèle est indisponible avec ton accès actuel. Choisis un autre modèle.')
  }
  return model.apiModel
}

function planToTier(plan: Plan, akashaModel?: string): ClaudeTier {
  // akasha-haiku → fast
  if (akashaModel === 'akasha-haiku') return 'fast'
  // akasha-opus → pro
  if (akashaModel === 'akasha-opus' && plan !== 'free') return 'pro'
  // free/automate → fast, build/complete → main, create → main
  if (plan === 'free') return 'fast'
  if (plan === 'automate') return 'fast'
  if (plan === 'build' || plan === 'complete') return 'main'
  return 'main'
}

export function getSystemPrompt(): string {
  return "Tu assistes l'utilisateur dans AKASHA AI. Tutoie-le et réponds en français par défaut. Utilise Markdown lorsque cela facilite la lecture."
}

// Loi 1 SMARANA-BRIEF.md : "Aucune app n'appelle l'API directement. Tout passe par smarana.ask()."
// AKASHA ne détient plus de client Anthropic — mémoire cross-écosystème + cache + usage
// centralisés dans @purama/smarana (packages/smarana).
export async function askClaude(
  messages: { role: 'user' | 'assistant'; content: string }[],
  plan: Plan = 'free',
  systemPrompt?: string,
  akashaModel?: string,
  userId?: string
): Promise<string> {
  const tier = planToTier(plan, akashaModel)
  const lastUserMsg = messages[messages.length - 1]
  const recentMessages = messages.slice(0, -1).filter((m) => m.role === 'user' || m.role === 'assistant')

  const result = await smarana.ask({
    appSlug: 'akasha_ai',
    userId,
    system: systemPrompt ?? getSystemPrompt(),
    recentMessages,
    message: lastUserMsg?.role === 'user' ? lastUserMsg.content : '',
    tier,
    maxTokens: TOKEN_LIMITS[plan],
  })
  return result.text
}

// streamClaude reste hors périmètre smarana (texte non-streaming seulement) — non touché (cf README.md §Hors périmètre P0/P1).
// On conserve l'import direct @anthropic-ai/sdk pour le streaming.
import Anthropic from '@anthropic-ai/sdk'

let anthropic: Anthropic | undefined

// Lazy: a missing ANTHROPIC_API_KEY must fail the request, not the module import (same class as the stripe eager-init bug).
function getAnthropic(): Anthropic {
  if (!anthropic) {
    const apiKey = process.env.ANTHROPIC_API_KEY
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY manquante')
    anthropic = new Anthropic({ apiKey })
  }
  return anthropic
}

export async function* streamClaude(
  messages: { role: 'user' | 'assistant'; content: string }[],
  plan: Plan = 'free',
  systemPrompt?: string,
  akashaModel?: string,
  signal?: AbortSignal,
  thinking?: {
    effort: 'high'
    onStatus?: (status: 'submitted' | 'rejected' | 'max_tokens') => void
  },
): AsyncGenerator<string> {
  const alias = akashaModel ?? MODEL_MAP[plan]
  const model = resolveModel(alias, plan)
  if (thinking && (!akashaModel || thinking.effort !== 'high' || !supportsAkashaDeepThinking(akashaModel))) {
    throw new Error('Cet effort de réflexion est indisponible pour le modèle choisi.')
  }
  if (thinking) signal?.throwIfAborted()
  const client = getAnthropic()
  const stream = client.messages.stream({
    model,
    max_tokens: TOKEN_LIMITS[plan],
    system: `${systemPrompt ?? getSystemPrompt()}\nModèle appelé pour cette réponse : ${model} (Anthropic).`,
    messages,
    ...(thinking && {
      thinking: { type: 'adaptive' as const, display: 'omitted' as const },
      output_config: { effort: thinking.effort },
    }),
  }, { signal, ...(thinking && { maxRetries: 0 }) })
  thinking?.onStatus?.('submitted')
  let receivedEvent = false
  try {
    for await (const event of stream) {
      receivedEvent = true
      if (event.type === 'message_delta' && event.delta.stop_reason === 'max_tokens') {
        thinking?.onStatus?.('max_tokens')
      }
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        yield event.delta.text
      }
    }
  } catch (error) {
    // Definitive HTTP refusals before any stream event cannot have generated a turn.
    // After any other submitted failure, the upstream usage is unknown.
    if (thinking && !receivedEvent && typeof Anthropic.APIError === 'function'
      && error instanceof Anthropic.APIError && [400, 401, 403, 404, 413, 422, 429].includes(error.status ?? 0)) {
      thinking.onStatus?.('rejected')
    }
    throw error
  }
}
