export const FLUX_MODEL_ID = 'black-forest-labs/flux-1.1-pro'

export const IMAGE_MODELS = [
  { id: 'flux', label: 'FLUX 1.1 Pro', unavailableReason: null },
  { id: 'dalle', label: 'DALL·E 3', unavailableReason: 'OpenAI a retiré DALL·E 3 de son API.' },
  { id: 'imagen', label: 'Pollinations Flux', unavailableReason: 'Le connecteur Pollinations de ce studio est indisponible.' },
] as const

export function resolveImageModel(value: unknown) {
  return value === undefined ? IMAGE_MODELS[0] : IMAGE_MODELS.find(model => model.id === value)
}
