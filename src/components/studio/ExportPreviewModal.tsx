import { useEffect, useState } from 'react'
import { Download, FileJson, FileSpreadsheet } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { callExportCsvUrl, callExportJsonUrl } from '@/lib/api'
import type { CallDetail } from '@/types/api'
type Format = 'sheet' | 'json' | 'csv' | 'jsonl'
const formats: ReadonlyArray<{ key: Format; name: string; description: string }> = [
  {
    key: 'sheet',
    name: 'Phiếu QA rút gọn',
    description: 'Kết luận đã chốt, tiêu chí và mốc dẫn chứng. Bỏ lời thoại, tên và nội dung ghi chú.',
  },
  {
    key: 'json',
    name: 'JSON Evidence',
    description: 'Lời thoại, vai và dự đoán của mô hình. Có thể chứa thông tin cá nhân.',
  },
  { key: 'csv', name: 'CSV thẩm định', description: 'Dữ liệu lượt thoại cho bảng tính.' },
  { key: 'jsonl', name: 'Feedback JSONL', description: 'Chỉ feedback của cuộc gọi này, không phải gold labels.' },
]
const LIMIT = 12000
export function ExportPreviewModal({ call, dirty }: { call: CallDetail; dirty: boolean }) {
  const [open, setOpen] = useState(false),
    [format, setFormat] = useState<Format>('json')
  const [preview, setPreview] = useState<{ url: string; content: string; truncated: boolean } | null>(null),
    [error, setError] = useState('')
  const hasSheet = !!call.sheet && call.reviewStatus === 'reviewed'
  const url =
    format === 'sheet'
      ? '/api/calls/' + encodeURIComponent(call.id) + '/export.qa.json?version=' + call.version
      : format === 'json'
        ? callExportJsonUrl(call.id)
        : format === 'csv'
          ? callExportCsvUrl(call.id)
          : `/api/calls/${encodeURIComponent(call.id)}/export.feedback.jsonl`
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setPreview(null)
    setError('')
    void (async () => {
      try {
        const r = await fetch(url, { credentials: 'same-origin', signal: controller.signal, cache: 'no-store' })
        if (!r.ok) throw new Error(`Không lấy được dữ liệu xuất (HTTP ${r.status}).`)
        const contentType = r.headers.get('content-type') ?? ''
        if (
          !(
            ((format === 'json' || format === 'sheet') && contentType.includes('application/json')) ||
            (format === 'csv' && contentType.includes('text/csv')) ||
            (format === 'jsonl' && contentType.includes('application/x-ndjson'))
          ) ||
          !r.body
        )
          throw new Error('Phản hồi xuất không hợp lệ.')
        const reader = r.body.getReader()
        const decoder = new TextDecoder()
        let content = '',
          size = 0,
          truncated = false
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            const remaining = LIMIT - size
            if (value.length > remaining) {
              content += decoder.decode(value.slice(0, remaining), { stream: true })
              truncated = true
              break
            }
            content += decoder.decode(value, { stream: true })
            size += value.length
          }
        } finally {
          await reader.cancel().catch(() => undefined)
          reader.releaseLock()
        }
        content += decoder.decode()
        if ((format === 'json' || format === 'sheet') && !truncated)
          content = JSON.stringify(JSON.parse(content), null, 2)
        if (!controller.signal.aborted) setPreview({ url, content, truncated })
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Không tải được bản xem trước.')
      }
    })()
    return () => controller.abort()
  }, [open, url, format])
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setFormat(hasSheet ? 'sheet' : 'json')
          setPreview(null)
          setError('')
          setOpen(true)
        }}
        className="gap-2"
      >
        <Download size={15} /> Xuất báo cáo
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>Xuất báo cáo · {call.id}</DialogTitle>
            <DialogDescription>File xuất dùng dữ liệu đã lưu. Chỉ chia sẻ với người được phép.</DialogDescription>
          </DialogHeader>
          {dirty && (
            <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
              Có bản nháp chưa lưu. Báo cáo không chứa các chỉnh sửa này.
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-[1fr_1.45fr]">
            <div className="space-y-2" role="group" aria-label="Định dạng xuất">
              {formats
                .filter((f) => hasSheet || f.key !== 'sheet')
                .map((f) => (
                  <button
                    key={f.key}
                    aria-pressed={format === f.key}
                    type="button"
                    onClick={() => {
                      if (f.key !== format) {
                        setPreview(null)
                        setError('')
                        setFormat(f.key)
                      }
                    }}
                    className={
                      'w-full rounded-xl border p-4 text-left ' +
                      (format === f.key ? 'border-cyan-400 bg-cyan-500/10' : 'border-slate-700 bg-card')
                    }
                  >
                    <span className="flex items-center gap-2 font-medium">
                      {f.key === 'csv' ? <FileSpreadsheet size={18} /> : <FileJson size={18} />} {f.name}
                    </span>
                    <span className="mt-2 block text-xs text-slate-400">{f.description}</span>
                  </button>
                ))}
            </div>
            <section className="min-w-0 rounded-xl border bg-card p-4">
              <h3 className="text-sm font-semibold">Xem trước nội dung</h3>
              {error ? (
                <p role="alert" className="mt-3 text-sm text-rose-300">
                  {error}
                </p>
              ) : preview?.url === url ? (
                <>
                  <pre className="mt-3 max-h-[340px] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-3 text-xs text-slate-300">
                    {preview.content || 'Không có bản ghi phù hợp.'}
                  </pre>
                  {preview.truncated && (
                    <p className="mt-2 text-xs text-slate-400">
                      Bản xem trước giới hạn 12 KB. Tải xuống để đọc đầy đủ.
                    </p>
                  )}
                </>
              ) : (
                <p role="status" className="mt-4 text-sm text-slate-400">
                  Đang đọc báo cáo...
                </p>
              )}
            </section>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Đóng
            </Button>
            {preview?.url === url && !error ? (
              <a
                className="inline-flex items-center gap-2 rounded-lg bg-teal-200 px-4 py-2 text-sm font-medium text-slate-950"
                href={url}
                download
              >
                <Download size={16} /> Tải xuống
              </a>
            ) : (
              <Button disabled>Tải xuống</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
