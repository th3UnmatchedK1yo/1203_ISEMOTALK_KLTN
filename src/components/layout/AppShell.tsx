import './studio-theme.css'
import { useAuth } from '@/components/auth/AuthProvider'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Link, useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Radio, BarChart3, Menu, PhoneCall, RefreshCw, AudioLines, Timer, GitCompare, BookOpen, Upload, X } from 'lucide-react'
import { manualSystemStatusQueryOptions } from '@/lib/api'
import { summarizeSystemStatus, type SystemBadgeTone } from '@/lib/contract'
import { useUploadModal } from '@/components/calls/UploadModalContext'

interface AppShellProps {
  children: ReactNode
}

const NAV_ITEMS = [
  { path: '/calls', label: 'Hàng đợi QA', icon: PhoneCall },
  { path: '/analytics', label: 'Phân tích & Tin cậy', icon: BarChart3 },
  { path: '/live', label: 'Hỗ trợ trực tiếp', icon: Radio },
  { path: '/study', label: 'Thử nghiệm QA', icon: Timer },
  { path: '/compare', label: 'So sánh phương pháp', icon: GitCompare },
  { path: '/intro', label: 'Xem hướng dẫn', icon: BookOpen },
]

const TONE_DOT: Record<SystemBadgeTone, string> = {
  unchecked: 'bg-slate-400',
  checking: 'bg-blue-400 animate-pulse',
  real: 'bg-emerald-400',
  mock: 'bg-sky-400',
  mixed: 'bg-indigo-400',
  degraded: 'bg-amber-400',
  offline: 'bg-rose-500',
}

const TONE_BOX: Record<SystemBadgeTone, string> = {
  unchecked: 'border-slate-700/80 bg-slate-900/90 text-slate-300',
  checking: 'border-blue-500/40 bg-blue-500/10 text-blue-200',
  real: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
  mock: 'border-sky-500/30 bg-sky-500/10 text-sky-200',
  mixed: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-200',
  degraded: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  offline: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
}

function formatClockTime(timestampMs: number): string {
  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(timestampMs))
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation()
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const { openUploadModal } = useUploadModal()
  const auth = useAuth()
  const [logoutError, setLogoutError] = useState('')
  const [logoutBusy, setLogoutBusy] = useState(false)
  const logout = async () => {
    if (logoutBusy || !window.confirm('Đăng xuất? Mọi bản nháp chưa lưu sẽ bị bỏ.')) return
    setLogoutBusy(true); setLogoutError('')
    try { await auth.logout() } catch (e) { setLogoutError(e instanceof Error ? e.message : 'Không xác nhận được đăng xuất.') } finally { setLogoutBusy(false) }
  }
  const uploadAfterDrawerClose = useRef(false)
  const menuTrigger = useRef<HTMLButtonElement>(null)

  // Disabled query: no mount, polling, focus, or reconnect requests to the GPU worker.
  const statusQuery = useQuery(manualSystemStatusQueryOptions)
  const checkStatus = () => { void statusQuery.refetch({ cancelRefetch: false }) }

  // Radix handles focus, backdrop, Escape and scroll locking. Close on desktop resize,
  // otherwise a hidden mobile modal could trap focus and lock the desktop page.
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 768px)')
    const onBreakpoint = () => { if (desktop.matches) setMobileMenuOpen(false) }
    onBreakpoint()
    desktop.addEventListener('change', onBreakpoint)
    return () => desktop.removeEventListener('change', onBreakpoint)
  }, [])

  useEffect(() => { setMobileMenuOpen(false) }, [location.pathname])

  const lastCheckedAt = Math.max(statusQuery.dataUpdatedAt, statusQuery.errorUpdatedAt) || null
  const statusSummary = summarizeSystemStatus(statusQuery.data, statusQuery.isError, statusQuery.isFetching)

  const checkedTimeLabel = lastCheckedAt ? formatClockTime(lastCheckedAt) : null

  const isNavActive = (path: string) =>
    location.pathname === path ||
    (path === '/calls' && (location.pathname === '/' || location.pathname.startsWith('/calls/')))

  const renderSidebarBody = (onNavigate?: () => void) => (
    <div className="studio-rail flex h-full min-h-0 flex-col overflow-y-auto bg-slate-950 text-slate-100">
      {/* Brand */}
      <div className={`flex h-14 shrink-0 items-center gap-2.5 border-b border-slate-800/80 px-4 ${onNavigate ? 'pr-12' : ''}`}>
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-300/10 text-teal-200">
          <AudioLines className="h-6 w-6" />
        </div>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold tracking-tight text-white">ISEmoTalk</div>
          <div className="truncate text-xs text-slate-400">Studio thẩm định</div>
        </div>
      </div>

      <div className="shrink-0 px-3 pt-4">
        <button type="button" onClick={() => {
          if (onNavigate) {
            // Close the first modal before opening another: no overlapping focus scopes.
            uploadAfterDrawerClose.current = true
            onNavigate()
          } else openUploadModal('upload')
        }} className="flex w-full items-center justify-center gap-2 rounded-xl bg-teal-200 px-3 py-2.5 text-sm font-semibold text-slate-950 hover:bg-teal-100 focus-visible:ring-2 focus-visible:ring-blue-400">
          <Upload className="h-4 w-4" aria-hidden="true" /> Tải lên cuộc gọi
        </button>
      </div>
      {/* Navigation */}
      <nav className="flex-1 space-y-1 px-3 py-4" aria-label="Điều hướng chính">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon
          const active = isNavActive(item.path)
          return (
            <Link
              key={item.path}
              to={item.path}
              onClick={onNavigate}
              aria-current={active ? 'page' : undefined}
              className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                active
                  ? 'bg-slate-800 text-white shadow-sm'
                  : 'text-slate-400 hover:bg-slate-900 hover:text-slate-100'
              }`}
            >
              <Icon className={`h-4 w-4 ${active ? 'text-blue-400' : 'text-slate-500'}`} />
              <span>{item.label}</span>
            </Link>
          )
        })}
      </nav>

      <div className="border-t border-slate-800 px-3 py-3 text-xs"><div className="font-medium break-words">{auth.user?.displayName}</div><div className="text-slate-400">{auth.user?.role === 'admin' ? 'Admin' : 'QA Reviewer'}</div><button type="button" disabled={logoutBusy} onClick={() => void logout()} className="mt-2 rounded border border-slate-600 px-3 py-1.5">Đăng xuất</button>{logoutError && <p role="alert">{logoutError}</p>}</div>
      {/* Manual System Status Widget */}
      {auth.user?.role==='admin'&&<div className="border-t border-slate-800/80 p-3">
        <div className={`rounded-lg border px-3 py-2.5 text-xs ${TONE_BOX[statusSummary.tone]}`}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-start gap-2" role="status" aria-live="polite">
              <span aria-hidden="true" className={`mt-1 h-2 w-2 flex-shrink-0 rounded-full ${TONE_DOT[statusSummary.tone]}`} />
              <span className="break-words font-medium">{statusSummary.label}</span>
            </div>
            <button
              type="button"
              onClick={checkStatus}
              disabled={statusQuery.isFetching}
              title="Kiểm tra thủ công trạng thái API và inference worker"
              className="inline-flex flex-shrink-0 items-center gap-1 rounded border border-white/25 px-1.5 py-0.5 text-xs font-medium transition-colors hover:bg-white/10 disabled:opacity-40"
            >
              <RefreshCw className={`h-3 w-3 ${statusQuery.isFetching ? 'animate-spin' : ''}`} />
              <span>{statusQuery.isFetching ? 'Đang kiểm' : 'Kiểm tra'}</span>
            </button>
          </div>
          <p className="mt-1.5 break-words text-xs leading-snug opacity-85" title={statusSummary.detail}>
            {statusSummary.detail}
          </p>
          <p className="studio-num mt-1 text-[10px] opacity-65">
            {checkedTimeLabel
              ? `Lần kiểm tra: ${checkedTimeLabel} (không trực tiếp)`
              : 'Chỉ kiểm tra khi được yêu cầu'}
          </p>

        </div>
      </div>}
    </div>
  )

  return (
    <DialogPrimitive.Root open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
      <div className="studio-space flex min-h-screen bg-background text-foreground">
        <a href="#studio-main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[60] focus:rounded-md focus:bg-card focus:p-3 focus:text-slate-100">Bỏ qua điều hướng</a>
        {/* Desktop Studio Sidebar */}
        <aside className="sticky top-0 hidden h-screen w-60 flex-shrink-0 border-r border-slate-800 md:block">
          {renderSidebarBody()}
        </aside>

        {/* Accessible, modal mobile drawer; existing Radix dependency. */}
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-slate-950/60 backdrop-blur-[1px] md:hidden" />
          <DialogPrimitive.Content
            className="fixed inset-y-0 left-0 z-50 w-64 max-w-[82vw] bg-slate-950 text-slate-100 shadow-xl outline-none md:hidden"
            onCloseAutoFocus={(event) => {
              if (uploadAfterDrawerClose.current) {
                uploadAfterDrawerClose.current = false
                event.preventDefault()
                const target = window.matchMedia('(min-width: 768px)').matches
                  ? document.getElementById('studio-main') : menuTrigger.current
                target?.focus({ preventScroll: true })
                openUploadModal('upload')
              } else if (window.matchMedia('(min-width: 768px)').matches) {
                event.preventDefault()
                document.getElementById('studio-main')?.focus()
              }
            }}
          >
            <DialogPrimitive.Title className="sr-only">Menu điều hướng ISEmoTalk</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">Chọn màn hình hoặc kiểm tra trạng thái hệ thống.</DialogPrimitive.Description>
            <DialogPrimitive.Close
              type="button"
              aria-label="Đóng menu"
              className="absolute right-3 top-3.5 rounded-md p-1 text-slate-300 hover:bg-slate-800 hover:text-white focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
            {renderSidebarBody(() => setMobileMenuOpen(false))}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>

        {/* Main Content Area */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-12 items-center justify-between border-b border-slate-700 bg-card/95 px-4 backdrop-blur md:hidden">
            <div className="flex items-center gap-2">
              <DialogPrimitive.Trigger asChild>
                <button ref={menuTrigger} type="button" aria-label="Mở menu điều hướng" className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 focus-visible:ring-2 focus-visible:ring-blue-500">
                  <Menu className="h-5 w-5" />
                </button>
              </DialogPrimitive.Trigger>
              <span className="text-sm font-semibold text-slate-100">ISEmoTalk</span>
            </div>
            <button
              type="button"
              onClick={checkStatus}
              disabled={statusQuery.isFetching}
              className="flex items-center gap-1.5 rounded-full border border-slate-700 bg-card px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
              title="Bấm để kiểm tra trạng thái hệ thống"
              aria-label={`Kiểm tra trạng thái hệ thống: ${statusSummary.label}`}
            >
              <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${TONE_DOT[statusSummary.tone]}`} />
              <span className="max-w-[140px] truncate">{statusSummary.label}</span>
            </button>
          </header>

          <main id="studio-main" tabIndex={-1} className="mx-auto w-full min-w-0 max-w-[1600px] flex-1 px-4 py-5 sm:px-6">{children}</main>
        </div>
      </div>
    </DialogPrimitive.Root>
  )
}
