import { importPage } from './lib/pageImport'
import { AuthProvider, useAuth } from './components/auth/AuthProvider'
import { LoginPage } from './pages/LoginPage'
import { LandingPage } from './pages/LandingPage'
import { Component, Suspense, lazy, useEffect, type ErrorInfo, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import { AppShell } from './components/layout/AppShell'
import { UploadModalProvider } from './components/calls/UploadModalContext'

const CallsPage = lazy(() => importPage('CallsPage', () => import('./pages/CallsPage')).then((m) => ({ default: m.CallsPage })))
const CallReviewPage = lazy(() => importPage('CallReviewPage', () => import('./pages/CallReviewPage')).then((m) => ({ default: m.CallReviewPage })))
const LivePage = lazy(() => importPage('LivePage', () => import('./pages/LivePage')))
const ComparePage = lazy(() => importPage('ComparePage', () => import('./pages/ComparePage')))
const StudyPage = lazy(() => importPage('StudyPage', () => import('./pages/StudyPage')))
const AnalyticsPage = lazy(() => importPage('AnalyticsPage', () => import('./pages/AnalyticsPage')).then((m) => ({ default: m.AnalyticsPage })))

function PageFallback() {
  return (
    <div role="status" aria-live="polite" className="flex min-h-[260px] items-center justify-center rounded-xl border border-slate-700/80 bg-card text-sm text-slate-400">
      Đang tải màn hình...
    </div>
  )
}

interface RouteErrorBoundaryState {
  hasError: boolean
}

class RouteErrorBoundary extends Component<{ children: ReactNode }, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): RouteErrorBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[RouteErrorBoundary]', error, info)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div role="alert" className="flex min-h-[260px] flex-col items-center justify-center gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-center">
          <AlertTriangle className="h-8 w-8 text-rose-300" />
          <div className="text-sm font-semibold text-rose-300">Đã xảy ra lỗi khi tải trang</div>
          <p className="max-w-md text-xs text-rose-300">Màn hình không thể hiển thị. Hãy thử tải lại trang.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            Tải lại trang
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

function ProtectedApp() {
  const location = useLocation()
  const auth = useAuth()
  // The tour remains reachable when an operator is signed in.
  if (location.pathname === '/intro' || (location.pathname === '/' && (!auth.user || location.hash))) {
    return <LandingPage signedIn={!!auth.user} />
  }
  if (auth.loading) return <PageFallback />
  if (!auth.user) return location.pathname === '/login' ? <LoginPage /> : <Navigate to="/login" replace />
  if (location.pathname === '/login' || location.pathname === '/') return <Navigate to="/calls" replace />

  return (
    <UploadModalProvider>
      <AppShell>
        <RouteErrorBoundary key={location.pathname}>
          <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/" element={<CallsPage />} />
              <Route path="/calls" element={<CallsPage />} />
              <Route
                path="/calls/:callId"
                element={<CallReviewPage />}
              />
              <Route
                path="/analytics"
                element={<AnalyticsPage />}
              />
              <Route path="/live" element={<LivePage />} />
              <Route path="/study" element={<StudyPage/>} />
              <Route path="/compare" element={<ComparePage />} />
              <Route path="*" element={<Navigate to="/calls" replace />} />
            </Routes>
          </Suspense>
        </RouteErrorBoundary>
      </AppShell>
    </UploadModalProvider>
  )
}

function App() {
 useEffect(()=>{
   document.documentElement.lang='vi'
   document.title='ISEmoTalk · Thẩm định cuộc gọi'
 },[])
 return <AuthProvider><ProtectedApp /></AuthProvider> }
export default App
