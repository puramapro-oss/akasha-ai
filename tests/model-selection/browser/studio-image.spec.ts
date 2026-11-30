import { expect, test } from '@playwright/test'
import { FLUX_MODEL_ID } from '../../../src/lib/studio-image-models'

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === 'http://127.0.0.1:51066' ? route.continue() : route.abort())
})

for (const [card, alias, message] of [
  ['dalle', 'dalle', 'OpenAI a retiré'],
  ['pollinations', 'imagen', 'Le connecteur Pollinations'],
]) {
  test(`la carte ${card} conserve son identité et bloque l’envoi`, async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem('fixture-flux-configured', 'true'))
    let calls = 0
    page.on('request', request => { if (request.url().endsWith('/api/generate/image')) calls++ })
    await page.goto('/dashboard/tools')
    const tile = page.getByTestId(`tool-card-${card}`)
    await expect(tile).toContainText('INDISPONIBLE')
    await tile.getByRole('button', { name: /Détails/ }).click()
    await expect(page).toHaveURL(new RegExp(`tab=image&model=${alias}$`))
    await expect(page.locator('button[aria-pressed=true]')).toContainText('Indisponible')
    await expect(page.getByRole('status')).toContainText(message)
    await page.getByTestId('studio-image-prompt').fill('Un lac du Jura')
    await expect(page.getByTestId('studio-image-generate')).toBeDisabled()
    expect(calls).toBe(0)
  })
}

test('la connexion manquante est visible dans le catalogue et le studio', async ({ page }) => {
  await page.goto('/dashboard/tools')
  const tile = page.getByTestId('tool-card-flux')
  await expect(tile).toContainText('INDISPONIBLE')
  await tile.getByRole('button', { name: /Détails/ }).click()
  await expect(page.getByRole('status')).toContainText('Replicate est indisponible')
  await page.getByTestId('studio-image-prompt').fill('Un lac')
  await expect(page.getByTestId('studio-image-generate')).toBeDisabled()
})

test('un lien ambigu demande un choix et le reçu confirme le modèle envoyé', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('fixture-flux-configured', 'true'))
  const received: unknown[] = []
  await page.route('**/api/generate/image', route => {
    received.push(route.request().postDataJSON())
    return route.fulfill({ json: {
      id: 'test', url: '/fixture-image.png', model: 'flux', provider: 'replicate', provider_model: FLUX_MODEL_ID,
    } })
  })
  await page.goto('/dashboard/studio?tab=image&model=flux&model=autre')
  await expect(page.getByRole('status')).toContainText('inconnu ou ambigu')
  await page.getByTestId('studio-image-prompt').fill('Un lac')
  await expect(page.getByTestId('studio-image-generate')).toBeDisabled()
  await page.getByRole('button', { name: 'FLUX 1.1 Pro' }).click()
  await expect(page.getByTestId('studio-image-prompt')).toHaveValue('Un lac')
  await expect(page).toHaveURL(/tab=image&model=flux$/)
  await page.getByTestId('studio-image-generate').click()
  await expect(page.getByRole('link', { name: /Télécharger|Telecharger/ })).toHaveAttribute('href', '/fixture-image.png')
  await expect(page.getByRole('heading', { name: 'Image générée avec FLUX 1.1 Pro via Replicate' })).toBeVisible()
  await expect(page.getByText('Télécharge l’image', { exact: false })).toBeVisible()
  expect(received).toEqual([{ prompt: 'Un lac', model: 'flux' }])
})

test('une ancienne image Pollinations reste lisible dans l’historique sans appel au fournisseur', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('fixture-images', JSON.stringify([{
    id: 'ancienne', result_url: 'https://image.pollinations.ai/prompt/ancien', prompt: 'Ancien projet',
  }])))
  const remote: string[] = []
  page.on('request', request => { if (new URL(request.url()).hostname === 'image.pollinations.ai') remote.push(request.url()) })
  await page.goto('/dashboard/studio')
  await expect(page.getByText('Ancien projet')).toBeVisible()
  await expect(page.getByText('Aperçu indisponible')).toBeVisible()
  expect(remote).toEqual([])
})

test('le studio rejette un reçu attribué à un autre modèle', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('fixture-flux-configured', 'true'))
  await page.route('**/api/generate/image', route => route.fulfill({ json: {
    url: 'https://replicate.delivery/fixture.png', model: 'flux', provider: 'replicate', provider_model: 'autre',
  } }))
  await page.goto('/dashboard/studio?tab=image&model=flux')
  await page.getByTestId('studio-image-prompt').fill('Un lac')
  const response = page.waitForResponse('**/api/generate/image')
  await page.getByTestId('studio-image-generate').click()
  await response
  await expect(page.getByTestId('studio-image-generate')).toBeEnabled()
  await expect(page.getByRole('link', { name: /Télécharger/ })).toHaveCount(0)
})
