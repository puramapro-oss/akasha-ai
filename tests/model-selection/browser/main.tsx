import { createRoot } from 'react-dom/client'
import ChatPage from '../../../src/app/(dashboard)/dashboard/chat/page'
import ToolsContent from '../../../src/app/(dashboard)/dashboard/tools/ToolsContent'
import StudioContent from '../../../src/components/studio/StudioContent'
import { useLocation } from './navigation'

function Harness() {
  const location = useLocation()
  const fluxConfigured = sessionStorage.getItem('fixture-flux-configured') === 'true'
  if (location.startsWith('/dashboard/tools')) return <ToolsContent fluxConfigured={fluxConfigured} />
  if (location.startsWith('/dashboard/studio')) return <StudioContent fluxConfigured={fluxConfigured} />
  return <ChatPage />
}
createRoot(document.getElementById('root')!).render(<Harness />)
