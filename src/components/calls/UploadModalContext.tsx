import { usePreventPageReload } from '@/lib/pageImport'
import { createContext, type ReactNode, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { UploadCallModal, type UploadModalTab } from './UploadCallModal'

interface UploadModalContextValue {
  openUploadModal: (defaultTab?: UploadModalTab) => void
}
const UploadModalContext = createContext<UploadModalContextValue | null>(null)

/** Mount once inside BrowserRouter and QueryClientProvider in 2B-2. */
export function UploadModalProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [defaultTab, setDefaultTab] = useState<UploadModalTab>('upload')
  usePreventPageReload(open)
  const openRef = useRef(false)
  const triggerRef = useRef<HTMLElement | null>(null)
  const openUploadModal = useCallback((tab: UploadModalTab = 'upload') => {
    if (openRef.current) return
    openRef.current = true
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setDefaultTab(tab)
    setOpen(true)
  }, [])
  const handleOpenChange = useCallback((next: boolean) => {
    openRef.current = next; setOpen(next)
  }, [])
  const restoreFocus = useCallback((event: Event) => {
    const target = triggerRef.current
    triggerRef.current = null
    if (target?.isConnected && target.getClientRects().length > 0) {
      event.preventDefault(); target.focus({ preventScroll: true })
    }
  }, [])
  const value = useMemo(() => ({ openUploadModal }), [openUploadModal])
  return (
    <UploadModalContext.Provider value={value}>
      {children}
      <UploadCallModal open={open} defaultTab={defaultTab} onOpenChange={handleOpenChange}
        onRestoreFocus={restoreFocus}
        onSuccess={(callId) => navigate('/calls', { state: { createdCallId: callId } })} />
    </UploadModalContext.Provider>
  )
}

export function useUploadModal(): UploadModalContextValue {
  const ctx = useContext(UploadModalContext)
  if (!ctx) throw new Error('useUploadModal must be used inside UploadModalProvider')
  return ctx
}
