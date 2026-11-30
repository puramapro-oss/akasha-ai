import { connection } from 'next/server'
import StudioContent from '@/components/studio/StudioContent'

export default async function StudioPage() {
  await connection()
  return <StudioContent fluxConfigured={Boolean(process.env.REPLICATE_API_TOKEN?.trim())} />
}
