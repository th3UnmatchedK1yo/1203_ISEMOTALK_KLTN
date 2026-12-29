import { useRef, useState } from 'react'
import { Navigate, Link } from 'react-router-dom'
import { ArrowLeft, ArrowRight, AudioLines, ShieldCheck } from 'lucide-react'
import { useAuth } from '@/components/auth/AuthProvider'
import { Button } from '@/components/ui/button'
export function LoginPage() {
  const auth = useAuth()
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  if (auth.user) return <Navigate to="/calls" replace />
  return (
    <main className="login-page studio-entry min-h-screen px-5 py-8">
      <div className="mx-auto max-w-[1120px]">
        <Link to="/" className="inline-flex items-center gap-2 text-sm text-slate-300 hover:text-white">
          <ArrowLeft size={16} /> Trang chủ ISEmoTalk
        </Link>
        <div className="grid min-h-[83vh] items-center gap-16 lg:grid-cols-2">
          <section className="hidden space-y-6 lg:block">
            <div className="brand-mark">
              <AudioLines size={30} />
            </div>
            <p className="eyebrow">ISEmoTalk · Studio</p>
            <h1 className="text-5xl font-semibold leading-tight tracking-tight">
              Nghe đúng đoạn.
              <br />
              <span className="text-cyan-300">Dẫn đúng lời.</span>
            </h1>
            <p className="max-w-md text-lg leading-relaxed text-slate-400">
              Đối chiếu lời thoại với bản ghi gốc rồi gắn mốc thời gian vào từng nhận xét.
            </p>
            <div className="flex items-center gap-3 rounded-xl border border-slate-700 p-4 text-sm text-slate-300">
              <ShieldCheck className="shrink-0 text-cyan-300" /> Dữ liệu cuộc gọi chỉ dành cho tài khoản đã
              đăng nhập.
            </div>
          </section>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              if (lock.current) return
              lock.current = true
              setBusy(true)
              setError('')
              try {
                await auth.login(name, password)
                setPassword('')
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Đăng nhập thất bại.')
              } finally {
                lock.current = false
                setBusy(false)
              }
            }}
            className="login-card mx-auto w-full max-w-md space-y-5 rounded-3xl border p-8 sm:p-10"
          >
            <div className="brand-mark lg:hidden">
              <AudioLines size={24} />
            </div>
            <div>
              <p className="eyebrow">Không gian QA</p>
              <h2 className="mt-3 text-3xl font-semibold">Đăng nhập</h2>
              <p className="mt-2 text-sm text-slate-400">Mở hàng đợi thẩm định cuộc gọi.</p>
            </div>
            <label className="block text-sm font-medium text-slate-200">
              Tài khoản
              <input
                required
                autoComplete="username"
                maxLength={120}
                disabled={busy}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="form-field mt-2 block w-full"
                placeholder="Tên đăng nhập"
              />
            </label>
            <label className="block text-sm font-medium text-slate-200">
              Mật khẩu
              <input
                required
                type="password"
                autoComplete="current-password"
                disabled={busy}
                maxLength={512}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="form-field mt-2 block w-full"
                placeholder="Mật khẩu của bạn"
              />
            </label>
            {(error || auth.error) && (
              <p
                role="alert"
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200"
              >
                {error || auth.error}
              </p>
            )}
            <Button
              className="h-12 w-full justify-between bg-blue-600 px-4 text-sm text-white hover:bg-blue-500"
              disabled={busy || auth.loading}
              type="submit"
            >
              {busy ? 'Đang đăng nhập...' : 'Đăng nhập'}
              <ArrowRight size={17} />
            </Button>
            <p className="text-xs leading-relaxed text-slate-400">
              Tài khoản do quản trị viên cấp.{' '}
              <Link to="/intro" className="text-teal-200 underline underline-offset-4">
                Xem hướng dẫn
              </Link>
            </p>
          </form>
        </div>
      </div>
    </main>
  )
}
