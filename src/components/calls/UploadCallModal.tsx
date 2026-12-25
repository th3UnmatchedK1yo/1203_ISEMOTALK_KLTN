import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, FileAudio, FileJson, Upload } from 'lucide-react'
import { ApiError } from '@/lib/api'
import {
  CALL_CREATION_POLICY, createSubmissionGuard, isUncertainCreationError, submitCallCreation,
  validateAudioFile, validateCallMetadata, validateDataFile, type CallCreationRequest,
} from '@/lib/callsQueue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

export type UploadModalTab = 'upload' | 'import'

interface UploadCallModalProps {
  open: boolean
  defaultTab?: UploadModalTab
  onOpenChange: (open: boolean) => void
  onSuccess?: (callId: string) => void
  onRestoreFocus?: (event: Event) => void
}

const AUDIO_ACCEPT = '.wav,.mp3,.m4a,audio/wav,audio/mpeg,audio/mp4'
const DATA_ACCEPT = '.json,.csv,application/json,text/csv'

export function UploadCallModal({ open, defaultTab = 'upload', onOpenChange, onSuccess, onRestoreFocus }: UploadCallModalProps) {
  const queryClient = useQueryClient()
  const uid = useId()
  const guard = useRef(createSubmissionGuard()).current
  const [tab, setTab] = useState<UploadModalTab>(defaultTab)
  const [title, setTitle] = useState('')
  const [agentName, setAgentName] = useState('')
  const [customerName, setCustomerName] = useState('')
  const [agentChannel, setAgentChannel] = useState<0 | 1>(0)
  const [audioFile, setAudioFile] = useState<File | null>(null)
  const [transcriptFile, setTranscriptFile] = useState<File | null>(null)
  const [resultsFile, setResultsFile] = useState<File | null>(null)
  const [importAudioFile, setImportAudioFile] = useState<File | null>(null)
  const [clientError, setClientError] = useState<string | null>(null)
  const [serverError, setServerError] = useState<unknown>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const uncertain = serverError !== null && isUncertainCreationError(serverError)
  const apiError = serverError instanceof ApiError ? serverError : null

  function clearFiles() {
    setAudioFile(null); setTranscriptFile(null); setResultsFile(null); setImportAudioFile(null)
  }
  function clearErrors() { setClientError(null); setServerError(null) }
  function resetForm() {
    setTitle(''); setAgentName(''); setCustomerName(''); setAgentChannel(0)
    clearFiles(); clearErrors()
  }

  useEffect(() => {
    if (open) setTab(defaultTab)
  }, [open, defaultTab])

  // Single one-argument mutation. No mutation context is forwarded as AbortSignal.
  // networkMode=always prevents an offline click from being silently replayed later.
  const mutation = useMutation({ ...CALL_CREATION_POLICY, mutationFn: submitCallCreation })

  function refreshCreatedCallQueries() {
    void queryClient.invalidateQueries({ queryKey: ['calls'] })
    void queryClient.invalidateQueries({ queryKey: ['analytics'] })
  }
  function handleClose(nextOpen: boolean) {
    if (guard.isLocked()) return
    if (!nextOpen) { resetForm(); mutation.reset() }
    onOpenChange(nextOpen)
  }
  function changeTab(value: string) {
    if (guard.isLocked() || uncertain || value === tab || (value !== 'upload' && value !== 'import')) return
    // Radix unmounts inactive file inputs. Clear their state too, so no invisible file gets submitted.
    clearFiles(); clearErrors(); mutation.reset(); setTab(value)
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (uncertain || guard.isLocked()) return
    clearErrors()
    const metaError = validateCallMetadata({ title, agentName, customerName })
    if (metaError) { setClientError(metaError); return }
    const meta = { title: title.trim() || undefined, agentName: agentName.trim() || undefined, customerName: customerName.trim() || undefined }
    let request: CallCreationRequest
    if (tab === 'upload') {
      const error = validateAudioFile(audioFile) ?? validateDataFile(transcriptFile, false)
      if (error || !audioFile) { setClientError(error ?? 'Vui lòng chọn âm thanh.'); return }
      request = { kind: 'upload', params: { ...meta, audio: audioFile, transcript: transcriptFile, agentChannel } }
    } else {
      const error = validateDataFile(resultsFile, true) ?? (importAudioFile ? validateAudioFile(importAudioFile) : null)
      if (error || !resultsFile) { setClientError(error ?? 'Vui lòng chọn kết quả.'); return }
      request = { kind: 'import', params: { ...meta, results: resultsFile, audio: importAudioFile, agentChannel: importAudioFile ? agentChannel : undefined } }
    }
    if (!guard.acquire()) return
    setIsSubmitting(true)
    let created: { id: string }
    try {
      created = await mutation.mutateAsync(request)
    } catch (error) {
      setServerError(error instanceof Error ? error : new Error('Không xác định được kết quả gửi tệp.'))
      if (isUncertainCreationError(error)) refreshCreatedCallQueries()
      return
    } finally {
      guard.release()
      setIsSubmitting(false)
    }
    refreshCreatedCallQueries()
    resetForm(); mutation.reset(); onOpenChange(false)
    onSuccess?.(created.id)
  }

  function chooseFile(setFile: (file: File | null) => void, file: File | null) {
    setFile(file); clearErrors()
  }
  const disabled = isSubmitting || uncertain
  const blockDismissWhileSending = (event: { preventDefault(): void }) => {
    if (guard.isLocked()) event.preventDefault()
  }
  const errorMessage = clientError ?? (apiError?.message || (serverError !== null ? 'Không xác định được kết quả gửi tệp.' : null))

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent
        className={`max-w-xl custom-scrollbar ${isSubmitting ? '[&>button]:hidden' : ''}`}
        onEscapeKeyDown={blockDismissWhileSending}
        onInteractOutside={blockDismissWhileSending}
        onCloseAutoFocus={onRestoreFocus}
        aria-busy={isSubmitting}
      >
        <DialogHeader>
          <DialogTitle>Tải lên hoặc nhập cuộc gọi mới</DialogTitle>
          <DialogDescription>Thêm ghi âm để phân tích hoặc nhập kết quả đã có. Chỉ dùng dữ liệu được phép xử lý.</DialogDescription>
        </DialogHeader>
        <Tabs value={tab} onValueChange={changeTab}>
          <TabsList className="grid h-auto w-full grid-cols-2">
            <TabsTrigger value="upload" disabled={disabled} className="gap-1.5 whitespace-normal"><FileAudio className="h-4 w-4 shrink-0" />Tải tệp ghi âm</TabsTrigger>
            <TabsTrigger value="import" disabled={disabled} className="gap-1.5 whitespace-normal"><FileJson className="h-4 w-4 shrink-0" />Nhập JSON/CSV</TabsTrigger>
          </TabsList>
          <p className="mt-2 text-xs text-slate-400">Đổi tab sẽ bỏ lựa chọn tệp hiện tại; thông tin cuộc gọi được giữ lại.</p>
          <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
            <fieldset disabled={disabled} className="min-w-0 space-y-4">
              <TabsContent value="upload" className="mt-0 space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor={`${uid}-audio`} className="text-sm font-medium">Tệp ghi âm <span className="text-rose-300">*</span></label>
                  <Input id={`${uid}-audio`} type="file" accept={AUDIO_ACCEPT} onChange={(e) => chooseFile(setAudioFile, e.target.files?.[0] ?? null)} />
                  <p className="text-xs text-slate-400">WAV, MP3, M4A · giới hạn mặc định 300 MiB. Máy chủ có thể đặt giới hạn thấp hơn.</p>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor={`${uid}-transcript`} className="text-sm font-medium">Transcript có sẵn (tùy chọn)</label>
                  <Input id={`${uid}-transcript`} type="file" accept={DATA_ACCEPT} onChange={(e) => chooseFile(setTranscriptFile, e.target.files?.[0] ?? null)} />
                  <p className="text-xs text-slate-400">JSON/CSV tối đa 16 MiB. Nếu có transcript hợp lệ, bỏ qua ASR; mô hình vẫn phân tích cảm xúc.</p>
                </div>
              </TabsContent>
              <TabsContent value="import" className="mt-0 space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor={`${uid}-results`} className="text-sm font-medium">Tệp kết quả <span className="text-rose-300">*</span></label>
                  <Input id={`${uid}-results`} type="file" accept={DATA_ACCEPT} onChange={(e) => chooseFile(setResultsFile, e.target.files?.[0] ?? null)} />
                  <p className="text-xs text-slate-400">JSON/CSV tối đa 16 MiB. Nguồn luôn là imported; không phục hồi verdict QA cũ. Dùng JSON evidence để nhập lại đầy đủ metadata.</p>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor={`${uid}-import-audio`} className="text-sm font-medium">Ghi âm đi kèm (tùy chọn)</label>
                  <Input id={`${uid}-import-audio`} type="file" accept={AUDIO_ACCEPT} onChange={(e) => chooseFile(setImportAudioFile, e.target.files?.[0] ?? null)} />
                  <p className="text-xs text-slate-400">WAV, MP3, M4A · mặc định tối đa 300 MiB.</p>
                </div>
              </TabsContent>
              {(tab === 'upload' || importAudioFile !== null) && (
                <fieldset className="space-y-1.5">
                  <legend className="text-sm font-medium">Kênh nhân viên (nếu âm thanh là stereo)</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {([0, 1] as const).map((channel) => (
                      <label key={channel} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-xs ${agentChannel === channel ? 'border-blue-500 bg-blue-500/10 text-blue-300' : 'border-slate-700/80 bg-card text-slate-200'}`}>
                        <input type="radio" name={`${uid}-channel`} value={channel} checked={agentChannel === channel} onChange={() => setAgentChannel(channel)} className="mt-0.5 accent-blue-600" />
                        <span><strong>Kênh {channel === 0 ? 'trái (0)' : 'phải (1)'}</strong><span className="block mt-1">= Nhân viên</span></span>
                      </label>
                    ))}
                  </div>
                  <p className="text-xs text-slate-400">Máy chủ xác định số kênh thực tế. Với mono, không suy ra vai từ lựa chọn này.</p>
                </fieldset>
              )}
              <div className="grid gap-3 border-t border-slate-700/80 pt-3 sm:grid-cols-2">
                <div className="space-y-1 sm:col-span-2">
                  <label htmlFor={`${uid}-title`} className="text-sm font-medium">Tiêu đề (tùy chọn)</label>
                  <Input id={`${uid}-title`} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="VD: Khiếu nại giao hàng" />
                </div>
                <div className="space-y-1">
                  <label htmlFor={`${uid}-agent`} className="text-sm font-medium">Nhân viên</label>
                  <Input id={`${uid}-agent`} maxLength={120} value={agentName} onChange={(e) => setAgentName(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label htmlFor={`${uid}-customer`} className="text-sm font-medium">Khách hàng</label>
                  <Input id={`${uid}-customer`} maxLength={120} value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
                </div>
              </div>
            </fieldset>
            {errorMessage && (
              <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                <div className="flex items-start gap-2 font-medium"><AlertCircle className="h-4 w-4 shrink-0" /><span>{errorMessage}</span></div>
                {apiError?.details?.length ? <ul className="mt-2 list-disc space-y-1 pl-6">{apiError.details.map((detail, i) => <li key={i}>{detail}</li>)}</ul> : null}
                {uncertain && <p className="mt-2 font-medium">Có thể máy chủ đã nhận cuộc gọi. Đóng hộp thoại và kiểm tra hàng đợi trước khi tải lại để tránh tạo bản ghi trùng.</p>}
              </div>
            )}
            {isSubmitting && <p role="status" className="text-xs text-slate-300">Đang gửi tệp tới API. Đây chưa phải tiến trình phân tích. Vui lòng không tải lại trang.</p>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={isSubmitting} onClick={() => handleClose(false)}>{uncertain ? 'Đóng để kiểm tra' : 'Hủy'}</Button>
              <Button type="submit" disabled={disabled} className="gap-1.5"><Upload className="h-4 w-4" />{isSubmitting ? 'Đang gửi...' : tab === 'upload' ? 'Tải lên & xử lý' : 'Nhập dữ liệu'}</Button>
            </DialogFooter>
          </form>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
