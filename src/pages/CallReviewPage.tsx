import { usePreventPageReload } from '@/lib/pageImport'
import { BusinessPanel } from '@/components/studio/BusinessPanel'
import { cleanSheet, validateSheet } from '../../shared/workflow'
import { buildEmotionVerdictPatch } from '@/lib/studioEvidence'
import { EMOTIONS } from '@/types/api'
import { useAuth } from '@/components/auth/AuthProvider'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useBlocker } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Tabs from '@radix-ui/react-tabs'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ExportPreviewModal } from '@/components/studio/ExportPreviewModal'
import { StudioAudioPlayer } from '@/components/studio/StudioAudioPlayer'
import { DualTrackTimeline } from '@/components/studio/DualTrackTimeline'
import { StudioTranscriptList } from '@/components/studio/StudioTranscriptList'
import { EvidenceInspector } from '@/components/studio/EvidenceInspector'
import { MomentsAndSummaryTab } from '@/components/studio/MomentsAndSummaryTab'
import { QaVerdictTab } from '@/components/studio/QaVerdictTab'
import { AuditLogTab } from '@/components/studio/AuditLogTab'
import { ApiError, getCallAuditLogs, submitCallReview, swapCallSpeakers } from '@/lib/api'
import {
  loadPreviewCall,
  getCallDetailPollingInterval,
  requestCallRetry,
  canExportCall,
} from '@/lib/callPreview'
import {
  createInitialReviewDraft,
  patchDraftUtterance,
  patchDraftAssessments,
  previewDraftUtterances,
  getDraftPendingResolutionIds,
  hasDirtyDraft,
  PROVENANCE_LABEL_VI,
  type ReviewDraftState,
} from '@/lib/contract'
import {
  computeTimelineDuration,
  findActiveUtterances,
  type StudioSeekRequest,
  type TranscriptFilterKey,
} from '@/lib/studioTimeline'
import { getStudioNoteInput, type StudioInlineEdit } from '@/lib/studioEvidence'
import {
  getMomentDraftSafety,
  isUncertainReviewOutcome,
  validateStudioAuditLogs,
} from '@/lib/studioReviewTabs'
import { validateStudioSnapshot, prepareStudioReview, canSwapStudio } from '@/lib/studioReview'
import type {
  CallDetail,
  MomentDto,
  MomentReviewPatch,
  UtteranceDto,
  UtteranceReviewPatch,
} from '@/types/api'

export function CallReviewPage() {
  const { callId } = useParams()
  return callId ? <StudioLoader key={callId} id={callId} /> : <p>Thiếu mã cuộc gọi.</p>
}
function StudioLoader({ id }: { id: string }) {
  const client = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const lock = useRef(false)
  const [retryUncertain, setRetryUncertain] = useState(false)
  const q = useQuery({
    queryKey: ['call-detail', id],
    queryFn: async ({ signal }) => validateStudioSnapshot(await loadPreviewCall(id, signal), id),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchIntervalInBackground: false,
    refetchInterval: (q) => getCallDetailPollingInterval(q.state.data, q.state.status === 'error'),
  })
  // Keep a mounted review session alive on a refetch error or newer version.
  const [initial, setInitial] = useState<CallDetail | null>(null)
  useEffect(() => {
    if (q.data?.status === 'ready' && !initial) setInitial(q.data)
  }, [q.data, initial])
  if (initial)
    return (
      <StudioSession initial={initial} latest={q.data} loadError={q.isError} refresh={() => q.refetch()} />
    )
  const c = q.data
  async function retry() {
    if (lock.current || c?.status !== 'failed' || q.isFetching || retryUncertain) return
    lock.current = true
    setRetrying(true)
    setError(null)
    try {
      await requestCallRetry(id)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Yêu cầu thất bại')
      setRetryUncertain(isUncertainReviewOutcome(e))
    } finally {
      await q.refetch()
      void client.invalidateQueries({ queryKey: ['calls'] })
      lock.current = false
      setRetrying(false)
    }
  }
  return (
    <section className="space-y-4 rounded-xl bg-card p-5 border">
      <Link to="/calls">← Hàng đợi QA</Link>
      <h1 className="text-xl font-semibold">{c?.title ?? id}</h1>
      {q.isPending ? (
        <p>Đang tải...</p>
      ) : q.isError ? (
        <p role="alert">{q.error.message}</p>
      ) : (
        <>
          <p>
            {c?.status} · {c?.progress}%
          </p>
          <p>
            {c?.error?.includes('Không kết nối được dịch vụ suy luận')
              ? 'AI tạm thời chưa khả dụng. Ghi âm đã lưu; bấm Thử lại sau khi hệ thống sẵn sàng.'
              : c?.error}
          </p>
          {c?.stageLog.map((s) => (
            <p key={s.stage}>
              {s.stage}: {s.state} · {s.detail}
            </p>
          ))}
        </>
      )}
      {error && (
        <p role="alert">
          {error}
          {retryUncertain ? ' · Chưa xác định kết quả; kiểm tra trước khi thử lại.' : ''}
        </p>
      )}
      <Button
        onClick={async () => {
          const r = await q.refetch()
          if (!r.isError) setRetryUncertain(false)
        }}
        disabled={q.isFetching || retrying}
      >
        Làm mới
      </Button>
      {c?.status === 'failed' && (
        <Button
          variant="outline"
          disabled={retrying || retryUncertain || q.isFetching}
          onClick={() => void retry()}
        >
          Thử lại
        </Button>
      )}
    </section>
  )
}
function StudioSession({
  initial,
  latest,
  loadError,
  refresh,
}: {
  initial: CallDetail
  latest: CallDetail | undefined
  loadError: boolean
  refresh: () => Promise<{ data?: CallDetail; isError: boolean }>
}) {
  const client = useQueryClient()
  const auth = useAuth()
  const [session, setSession] = useState(() => ({
    snapshot: initial,
    draft: createInitialReviewDraft(initial, auth.user?.username),
  }))
  const live = useRef(session)
  const [inlineEdit, setInline] = useState<StudioInlineEdit | null>(null)
  const inlineRef = useRef(inlineEdit)
  const [selected, setSelected] = useState<string | null>(initial.utterances[0]?.id ?? null)
  const [filter, setFilter] = useState<TranscriptFilterKey>('all')
  const [tab, setTab] = useState('evidence')
  const [model, setModel] = useState(
    () => new URLSearchParams(window.location.search).get('mode') === 'model',
  )
  const [currentTime, setTime] = useState(0)
  const [media, setMedia] = useState<{ key: string; duration: number } | null>(null)
  const [seekRequest, setSeek] = useState<StudioSeekRequest | null>(null)
  const seq = useRef(0)
  const lock = useRef(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [conflict, setConflict] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [message, setMessage] = useState('')
  const [dialog, setDialog] = useState<'swap' | 'reload' | null>(null)
  const { snapshot, draft } = session
  const dirty = useMemo(() => hasDirtyDraft(snapshot, draft), [snapshot, draft])
  const projected = useMemo(() => previewDraftUtterances(snapshot, draft), [snapshot, draft])
  const pending = useMemo(() => getDraftPendingResolutionIds(snapshot, draft), [snapshot, draft])
  const safety = useMemo(() => getMomentDraftSafety(snapshot, draft), [snapshot, draft])
  const versionConflict = conflict || Boolean(latest && latest.version > snapshot.version)
  const blocked =
    saving ||
    snapshot.status !== 'ready' ||
    Boolean(latest && latest.status !== 'ready') ||
    loadError ||
    versionConflict ||
    uncertain
  const mediaKey = `${snapshot.id}:${snapshot.audioUrl}:${snapshot.attempts}`
  const duration = computeTimelineDuration(
    media?.key === mediaKey ? media.duration : snapshot.duration,
    projected,
  )
  const active = useMemo(
    () => findActiveUtterances(projected, currentTime).activeIds,
    [projected, currentTime],
  )
  const selectedU = projected.find((u) => u.id === selected) ?? null
  const selectedOrig = snapshot.utterances.find((u) => u.id === selected) ?? null
  const leave = dirty || inlineEdit !== null || saving || uncertain
  usePreventPageReload(leave)
  const blocker = useBlocker(leave)
  useEffect(() => {
    if (blocker.state === 'blocked') {
      if (!lock.current && window.confirm('Rời Studio và bỏ bản nháp chưa lưu?')) blocker.proceed()
      else blocker.reset()
    }
  }, [blocker])
  useEffect(() => {
    if (!leave) return
    const f = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', f)
    return () => window.removeEventListener('beforeunload', f)
  }, [leave])
  useEffect(() => {
    if (versionConflict || uncertain) setTab(model ? 'evidence' : 'qa')
  }, [versionConflict, uncertain, model])
  const replace = (c: CallDetail) => {
    const next = { snapshot: c, draft: createInitialReviewDraft(c, live.current.draft.actor) }
    live.current = next
    setSession(next)
    inlineRef.current = null
    setInline(null)
    setConflict(false)
    setUncertain(false)
    setError(null)
    if (!c.utterances.some((u) => u.id === selected)) setSelected(c.utterances[0]?.id ?? null)
  }
  const patch = (fn: (d: ReviewDraftState, c: CallDetail) => ReviewDraftState) => {
    if (lock.current || blocked) throw new Error('Thẩm định đang khóa.')
    const cur = live.current
    const next = { ...cur, draft: fn(cur.draft, cur.snapshot) }
    live.current = next
    setSession(next)
    if (
      error instanceof ApiError &&
      ['unresolved_review', 'incomplete_assessment', 'missing_evidence'].includes(error.code ?? '')
    )
      setError(null)
  }
  const patchU = (id: string, p: UtteranceReviewPatch) => patch((d, c) => patchDraftUtterance(c, d, id, p))
  const patchM = (id: string, p: MomentReviewPatch) =>
    patch((d, c) => {
      if (!c.moments.some((m) => m.id === id)) throw new Error('Không có điểm nóng trong snapshot.')
      return { ...d, moments: { ...d.moments, [id]: { ...d.moments[id], ...p } } }
    })
  const seek = useCallback(
    (t: number, autoPlay = false, stopAt?: number) => {
      setSeek({ callId: snapshot.id, time: t, seq: ++seq.current, autoPlay, stopAt })
    },
    [snapshot.id],
  )
  const select = useCallback((id: string) => {
    setSelected(id)
    setTab('evidence')
  }, [])
  const selectTimeline = useCallback(
    (u: UtteranceDto) => {
      select(u.id)
      seek(u.start)
    },
    [select, seek],
  )
  const mediaResolved = useCallback((d: number) => setMedia({ key: mediaKey, duration: d }), [mediaKey])
  function jump(id: string) {
    if (!projected.some((u) => u.id === id)) return
    setFilter('all')
    setSelected(id)
    if (model) setTab('evidence')
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        Array.from(document.querySelectorAll<HTMLElement>('[data-utterance-id]'))
          .find((el) => el.dataset.utteranceId === id)
          ?.scrollIntoView({ block: 'nearest' })
      }),
    )
  }
  function seekU(u: UtteranceDto, mode: 'clip' | 'continue' = 'clip') {
    select(u.id)
    const play = Boolean(snapshot.hasAudio && snapshot.audioUrl)
    seek(u.start, play, play && mode === 'clip' ? u.end : undefined)
  }
  const seekM = useCallback(
    (m: MomentDto) => {
      const uid = m.utteranceIds.find((id) => projected.some((u) => u.id === id))
      if (uid) select(uid)
      seek(m.start)
    },
    [projected, select, seek],
  )
  const audit = useQuery({
    queryKey: ['audit', snapshot.id, 200],
    enabled: tab === 'audit',
    queryFn: async ({ signal }) =>
      validateStudioAuditLogs((await getCallAuditLogs(snapshot.id, 200, signal)).items, snapshot.id, 200),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  async function write(kind: 'save' | 'complete' | 'swap') {
    if (lock.current) return
    const { snapshot: c, draft: d } = live.current
    let body
    try {
      if (kind === 'swap') {
        if (!canSwapStudio(c, d, inlineRef.current !== null, blocked))
          throw new Error('Lưu hoặc hoàn tác nháp trước khi đổi vai.')
      } else
        body = prepareStudioReview(c, d, kind === 'complete', {
          hasOpenInlineEdit: inlineRef.current !== null,
          isSaving: false,
          versionConflict,
          reconciliationRequired: uncertain,
          disabled: loadError || Boolean(latest && latest.status !== 'ready'),
        })
      if (kind === 'complete' && body) {
        if (sheetBlock) throw new Error(sheetBlock)
        body.sheet = cleanSheet(d.sheet)
      }
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
      setTab(model ? 'evidence' : 'qa')
      return
    }
    lock.current = true
    setSaving(true)
    setError(null)
    setMessage('')
    setDialog(null)
    try {
      const next = validateStudioSnapshot(
        kind === 'swap'
          ? await swapCallSpeakers(c.id, { baseVersion: d.baseVersion, actor: d.actor })
          : await submitCallReview(c.id, body!),
        c.id,
        c.version + 1,
      )
      if (next.status !== 'ready')
        throw new ApiError('Snapshot sau lưu không sẵn sàng.', { status: 200, code: 'invalid_call_detail' })
      await client.cancelQueries({ queryKey: ['call-detail', c.id], exact: true })
      replace(next)
      client.setQueryData(['call-detail', c.id], next)
      setMessage('Máy chủ đã xác nhận lưu.')
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
      if (e instanceof ApiError && e.status === 409 && e.code === 'version_conflict') setConflict(true)
      if (isUncertainReviewOutcome(e) || !(e instanceof ApiError) || (e.status >= 200 && e.status < 300))
        setUncertain(true)
      setTab(model ? 'evidence' : 'qa')
    } finally {
      lock.current = false
      setSaving(false)
      void client.invalidateQueries({ queryKey: ['calls'] })
      void client.invalidateQueries({ queryKey: ['analytics'] })
      void client.invalidateQueries({ queryKey: ['audit', c.id] })
    }
  }
  async function reconcile(discard: boolean) {
    if (lock.current) return
    lock.current = true
    setSaving(true)
    setDialog(null)
    try {
      const r = await refresh()
      if (r.isError || !r.data) throw new Error('Không tải được snapshot mới.')
      const c = validateStudioSnapshot(r.data, snapshot.id)
      if (c.version < snapshot.version) throw new Error('Máy chủ trả phiên bản cũ hơn snapshot.')
      if (discard) {
        if (c.status !== 'ready') throw new Error('Snapshot mới chưa sẵn sàng.')
        replace(c)
        setMessage('Đã tải phiên bản mới; nháp cũ được bỏ theo xác nhận.')
      } else {
        setMessage(
          `Máy chủ hiện v${c.version}; nháp v${draft.baseVersion} vẫn giữ nguyên. ${c.version === draft.baseVersion ? 'Không thấy phiên bản mới tại thời điểm kiểm tra; cần xác nhận lại trước khi ghi.' : 'Hãy đối chiếu và tải lại có xác nhận.'}`,
        )
      }
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      lock.current = false
      setSaving(false)
    }
  }
  const changed = safety.hasTranscriptDraftChanges || safety.hasSpeakerDraftChanges
  const sheetBlock = changed
    ? 'Lưu thay đổi lời thoại hoặc vai trước khi chốt.'
    : validateSheet(draft.sheet, draft.opStatus, draft.emoStatus, projected)
  const verdict = (
    <QaVerdictTab
      sheetBlock={sheetBlock}
      call={snapshot}
      draft={draft}
      projectedUtterances={projected}
      pendingResolutionIds={pending}
      isDirty={dirty}
      hasOpenInlineEdit={inlineEdit !== null}
      isSaving={saving}
      submitError={error}
      versionConflict={versionConflict}
      reconciliationRequired={uncertain}
      onChangeAssessments={(p) => patch((d) => patchDraftAssessments(d, p))}
      authenticatedActor={auth.user?.username}
      onChangeActor={(actor) => patch((d) => ({ ...d, actor }))}
      onChangeOverallNote={(overallNote) => patch((d) => ({ ...d, overallNote }))}
      onChangeFollowUp={(followUp) => patch((d) => ({ ...d, followUp }))}
      onJumpToUtterance={jump}
      onSaveDraft={() => void write('save')}
      onCompleteReview={() => void write('complete')}
      onRequestReloadLatest={() => setDialog('reload')}
      onReconcileLatest={() => void reconcile(false)}
      disabled={blocked}
    />
  )
  const timings = snapshot.stageLog.filter((s) => s.state === 'done' && Number.isFinite(s.inferenceMs))
  const historyTab = (
    <>
      {timings.length > 0 && (
        <section className="mb-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
          <h3 className="font-semibold">Thời gian xử lý tại máy suy luận</h3>
          <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {timings.map((s) => (
              <div key={s.stage}>
                <dt className="text-xs text-slate-300">
                  {
                    {
                      validate: 'Đọc và kiểm tra âm thanh',
                      transcribe: 'Nhận dạng lời nói',
                      diarize: 'Tách người nói',
                      emotion: 'Nhận diện cảm xúc',
                      finalize: 'Hoàn tất',
                    }[s.stage]
                  }
                </dt>
                <dd className="font-semibold tabular-nums text-teal-200">
                  {s.inferenceMs!.toLocaleString('vi-VN', { maximumFractionDigits: 3 })} ms
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-slate-400">
            Chỉ tính các bước đã đo. Thời gian chờ và truyền tệp được loại trừ.
          </p>
        </section>
      )}
      <AuditLogTab
        callId={snapshot.id}
        auditLogs={audit.data ?? []}
        requestedLimit={200}
        validUtteranceIds={snapshot.utterances.map((u) => u.id)}
        isLoading={audit.isPending || audit.isFetching}
        errorMessage={audit.error?.message}
        hasUnsavedDraft={leave}
        onRefresh={() => void audit.refetch()}
        onSelectUtterance={jump}
      />
    </>
  )
  function nextLabel() {
    const i = pending.indexOf(selected ?? '')
    if (pending.length) jump(pending[(i + 1) % pending.length])
  }
  useEffect(() => {
    if (!model || blocked || inlineEdit || dialog) return
    function keyboard(e: KeyboardEvent) {
      if (
        !e.altKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.metaKey ||
        e.repeat ||
        e.isComposing ||
        (e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable],[role="dialog"]')
      )
        return
      if (e.code === 'KeyN') {
        e.preventDefault()
        nextLabel()
        return
      }
      const em = EMOTIONS[['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(e.code)]
      if (em && selectedU) {
        e.preventDefault()
        patchU(selectedU.id, buildEmotionVerdictPatch(selectedU, em, selectedU.text !== selectedOrig?.text))
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  })
  const unresolved =
    error instanceof ApiError && error.code === 'unresolved_review' ? error.utteranceIds : undefined
  return (
    <div className="space-y-4">
      <header className="studio-heading flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3">
        <Link to="/calls" className="text-sm text-blue-300">
          ← Hàng đợi
        </Link>
        <div className="flex-1 min-w-0">
          <h1 className="text-lg font-semibold break-words">{snapshot.title}</h1>
          <p className="text-xs text-slate-400">
            {snapshot.id} · v{snapshot.version} ·{' '}
            {snapshot.provenance ? PROVENANCE_LABEL_VI[snapshot.provenance] : 'Nguồn chưa rõ'}{' '}
            {model
              ? '· ' + pending.length + ' lượt chờ nhãn'
              : '· ' + (snapshot.reviewStatus === 'reviewed' ? 'Đã chốt' : 'Chưa chốt')}{' '}
            {dirty ? '· Có nháp' : ''}
          </p>
        </div>
        <Button
          variant="outline"
          disabled={!canSwapStudio(snapshot, draft, inlineEdit !== null, blocked)}
          onClick={() => setDialog('swap')}
        >
          Đảo vai KH ↔ NV
        </Button>
        {canExportCall(snapshot) && (
          <ExportPreviewModal call={snapshot} dirty={dirty || inlineEdit !== null} />
        )}
        <Button
          className="bg-blue-600 text-white hover:bg-blue-500"
          disabled={blocked || !dirty || inlineEdit !== null || safety.mixedMomentRoleEdits}
          onClick={() => void write('save')}
        >
          Lưu thẩm định
        </Button>
        <Button variant="outline" disabled={saving} onClick={() => setDialog('reload')}>
          Tải lại
        </Button>
      </header>
      {(versionConflict || uncertain || loadError || message) && (
        <p role="status" className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-300">
          {versionConflict ? 'Snapshot đã cũ. ' : ''}
          {uncertain ? 'Chưa xác định kết quả ghi. ' : ''}
          {loadError ? 'Không tải được phiên bản mới. ' : ''}
          {message}
        </p>
      )}
      <div className="mode-row">
        <nav aria-label="Chế độ Studio">
          <button
            aria-pressed={!model}
            disabled={!!inlineEdit}
            onClick={() => {
              setModel(false)
              setTab('sheet')
            }}
          >
            Thẩm định cuộc gọi
          </button>
          <button
            aria-pressed={model}
            disabled={!!inlineEdit}
            onClick={() => {
              setModel(true)
              setTab('evidence')
            }}
          >
            Kiểm tra AI
          </button>
        </nav>
        {model ? (
          <>
            <span>Alt + 1 / 2 / 3 / 4 · Trung tính / Vui / Buồn / Giận</span>
            <button disabled={!pending.length || !!inlineEdit} onClick={nextLabel}>
              Lượt cần rà tiếp theo ({pending.length}) · Alt + N
            </button>
          </>
        ) : (
          <span>Chọn lời thoại → dẫn chứng → kết luận</span>
        )}
      </div>
      {error && (
        <p role="alert" className="case-warn">
          {error.message}
        </p>
      )}
      <StudioAudioPlayer
        call={snapshot}
        currentTime={currentTime}
        timelineDuration={duration}
        seekRequest={seekRequest}
        onTimeUpdate={setTime}
        onDurationResolved={mediaResolved}
      />
      {!model ? (
        <BusinessPanel
          call={snapshot}
          turns={projected}
          active={active}
          selected={selected}
          tab={tab}
          changeTab={setTab}
          onJump={jump}
          onSeek={seek}
          changed={changed}
          locked={blocked}
          dirty={dirty}
          inline={inlineEdit}
          setInline={(e) => {
            if (!lock.current) {
              inlineRef.current = e
              setInline(e)
            }
          }}
          patch={patchU}
          sheet={draft.sheet}
          onEdit={(sheet) => patch((d) => ({ ...d, sheet }))}
          verdict={verdict}
          history={historyTab}
        />
      ) : (
        <>
          <DualTrackTimeline
            duration={duration}
            channels={snapshot.channels}
            speakerSource={snapshot.speakerSource}
            utterances={projected}
            moments={snapshot.moments}
            currentTime={currentTime}
            selectedUtteranceId={selected}
            activeUtteranceIds={active}
            onSeek={seek}
            onSelectUtterance={selectTimeline}
            onSelectMoment={seekM}
          />
          <div className="grid min-w-0 gap-4 xl:grid-cols-12">
            <div className="min-w-0 xl:col-span-7 xl:h-[68vh] overflow-auto">
              <StudioTranscriptList
                utterances={projected}
                originalUtterances={snapshot.utterances}
                hasAudio={snapshot.hasAudio}
                selectedUtteranceId={selected}
                activeUtteranceIds={active}
                unresolvedIds={unresolved ?? pending}
                filter={filter}
                onFilterChange={setFilter}
                inlineEdit={inlineEdit}
                onInlineEditChange={(e) => {
                  if (!lock.current) {
                    inlineRef.current = e
                    setInline(e)
                  }
                }}
                onSelectUtterance={select}
                onSeekUtterance={seekU}
                onPatchUtterance={patchU}
                onResetUtteranceDraft={(id) => {
                  if (window.confirm('Hoàn tác nháp lượt này?'))
                    patch((d) => {
                      const utterances = { ...d.utterances }
                      const freshVerdicts = { ...d.freshVerdicts }
                      delete utterances[id]
                      delete freshVerdicts[id]
                      return { ...d, utterances, freshVerdicts }
                    })
                }}
                disabled={blocked}
              />
            </div>
            <Tabs.Root
              value={tab}
              onValueChange={setTab}
              className="min-w-0 rounded-xl border bg-card p-3 xl:col-span-5 xl:h-[68vh] overflow-auto"
            >
              <Tabs.List className="mb-3 flex flex-wrap gap-1" aria-label="Inspector">
                {[
                  ['evidence', 'Bằng chứng AI'],
                  ['moments', 'Điểm nóng'],
                  ['audit', 'Lịch sử'],
                ].map(([v, label]) => (
                  <Tabs.Trigger
                    key={v}
                    value={v}
                    className="rounded px-2 py-2 text-xs font-medium data-[state=active]:bg-blue-600 data-[state=active]:text-white"
                  >
                    {label}
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
              <Tabs.Content value="evidence">
                <EvidenceInspector
                  utterance={selectedU}
                  snapshotUtterance={selectedOrig}
                  provenance={snapshot.provenance}
                  noteInput={getStudioNoteInput(selectedU, draft)}
                  hasAudio={snapshot.hasAudio}
                  onPatchUtterance={patchU}
                  onSeekUtterance={seekU}
                  disabled={blocked || inlineEdit !== null}
                />
              </Tabs.Content>
              <Tabs.Content value="moments">
                <MomentsAndSummaryTab
                  call={snapshot}
                  draftMoments={draft.moments}
                  hasTranscriptDraftChanges={safety.hasTranscriptDraftChanges}
                  hasSpeakerDraftChanges={safety.hasSpeakerDraftChanges}
                  onPatchMoment={patchM}
                  onSeekMoment={seekM}
                  onDiscardMomentDrafts={() => {
                    if (window.confirm('Bỏ nháp đánh giá điểm nóng?')) patch((d) => ({ ...d, moments: {} }))
                  }}
                  disabled={blocked || inlineEdit !== null}
                />
              </Tabs.Content>
              <Tabs.Content value="audit">{historyTab}</Tabs.Content>
            </Tabs.Root>
          </div>
        </>
      )}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setDialog(null)
        }}
      >
        <DialogContent>
          <DialogTitle>{dialog === 'swap' ? 'Xác nhận đảo vai' : 'Tải lại snapshot'}</DialogTitle>
          <DialogDescription>
            {dialog === 'swap'
              ? 'Đổi vai toàn cuộc gọi, hủy các đánh giá không còn phù hợp.'
              : 'Chỉ bỏ nháp và editor sau khi tải thành công snapshot mới. Thao tác này không tự gửi lại yêu cầu ghi.'}
          </DialogDescription>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Hủy
            </Button>
            <Button
              disabled={saving}
              onClick={() => (dialog === 'swap' ? void write('swap') : void reconcile(true))}
            >
              Xác nhận
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
