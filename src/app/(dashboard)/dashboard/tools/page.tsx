import { connection } from 'next/server'
import ToolsContent from './ToolsContent'

export default async function ToolsPage() {
  await connection()
  return <ToolsContent fluxConfigured={Boolean(process.env.REPLICATE_API_TOKEN?.trim())} />
}
