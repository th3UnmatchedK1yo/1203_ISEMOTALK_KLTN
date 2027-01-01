import { AlertTriangle, Check, Info, Play, ShieldAlert, Volume2 } from 'lucide-react'
import { getPreviewConflictKind, getPreviewVerdict } from '@/lib/callPreview'
import {
  classifyMetadataKind,
  EMOTION_LABEL_VI,
  formatConformalSetVi,
  formatDecimal,
  formatPercent01,
  formatSecondsClock,
  getAbstainReasonLabelVi,
  isLowAsrHeuristic,
  PROVENANCE_LABEL_VI,
  SPEAKER_LABEL_VI,
  UI_LOW_ASR_HEURISTIC_THRESHOLD,
} from '@/lib/contract'
import { EMOTIONS, type Emotion, type PredictionDto, type Provenance, type UtteranceDto, type UtteranceReviewPatch } from '@/types/api'
import { Button } from '@/components/ui/button'
import { buildEmotionVerdictPatch, getModalityDistribution, lexicalUnavailableLabel, unitMetric } from '@/lib/studioEvidence'
export { buildEmotionVerdictPatch } from '@/lib/studioEvidence'

export interface EvidenceInspectorProps {
  /** Projected utterance from previewDraftUtterances(call, draft). */
  utterance: UtteranceDto | null
  /** Same utterance from the pinned saved call, for draft-vs-snapshot evidence edits. */
  snapshotUtterance: UtteranceDto | null
  provenance: Provenance | null
  /** Raw note from draft.utterances[uid]?.note ?? utterance.review.note; do not trim while typing. */
  noteInput: string
  /** False if no audio; an optional seek callback may still navigate the evidence clock. */
  hasAudio: boolean
  onPatchUtterance: (utteranceId: string, patch: UtteranceReviewPatch) => void
  onSeekUtterance?: (utterance: UtteranceDto, mode?: 'clip' | 'continue') => void
  disabled?: boolean
}

const BAR_FILL: Record<Emotion, string> = {
  neutral: 'bg-slate-400',
  happy: 'bg-emerald-500',
  sad: 'bg-indigo-500',
  angry: 'bg-red-500',
}

const EMO_BTN_ACTIVE: Record<Emotion, string> = {
  neutral: 'border-slate-700 bg-slate-800 text-white',
  happy: 'border-emerald-600 bg-emerald-600 text-white',
  sad: 'border-indigo-600 bg-indigo-600 text-white',
  angry: 'border-red-600 bg-red-600 text-white',
}

function ModalityDistributionRow({
  title,
  prediction,
  emptyLabel,
}: {
  title: string
  prediction: PredictionDto | null
  emptyLabel: string
}) {
  if (!prediction) {
    return (
      <div className="rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-slate-200">{title}</span>
          <span className="text-xs italic text-slate-400">{emptyLabel}</span>
        </div>
      </div>
    )
  }

  const distribution = getModalityDistribution(prediction)
  return (
    <div className="rounded-lg border border-slate-700/80 bg-card px-3 py-2.5">
      <div className="mb-2 flex items-center justify-between text-xs">
        <span className="font-medium text-slate-200">{title}</span>
        <span className="studio-num font-mono text-xs text-slate-300">
          Top-1: <strong className="text-slate-100">{EMOTION_LABEL_VI[prediction.emotion]}</strong> (
          {formatPercent01(prediction.confidence, 1)})
        </span>
      </div>

      {distribution.kind === 'provided' ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {EMOTIONS.map((emo) => {
            const p = distribution.probs[emo]
            const pct = p * 100
            const isTop = emo === prediction.emotion
            return (
              <div key={emo} className="space-y-1">
                <div className="flex h-12 items-end rounded bg-slate-800/60 p-1">
                  <div
                    className={`w-full rounded-sm transition-all ${BAR_FILL[emo]} ${isTop ? 'opacity-100' : 'opacity-70'}`}
                    style={{ height: `${pct}%` }}
                    title={`${EMOTION_LABEL_VI[emo]}: ${formatPercent01(p, 1)}`}
                  />
                </div>
                <div className="text-center">
                  <div className={`break-words text-xs ${isTop ? 'font-semibold text-slate-100' : 'text-slate-400'}`}>
                    {EMOTION_LABEL_VI[emo]}
                  </div>
                  <div className="studio-num font-mono text-xs text-slate-300">{formatPercent01(p, 1)}</div>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <p className="text-xs italic text-slate-400">
          {distribution.kind === 'invalid'
            ? 'Phân bố xác suất không hợp lệ hoặc không nhất quán — không vẽ biểu đồ.'
            : 'Không có phân bố xác suất 4 lớp — chỉ hiển thị Top-1 và độ tin cậy được lưu.'}
        </p>
      )}
    </div>
  )
}

export function EvidenceInspector({
  utterance,
  snapshotUtterance,
  provenance,
  noteInput,
  hasAudio,
  onPatchUtterance,
  onSeekUtterance,
  disabled = false,
}: EvidenceInspectorProps) {
  if (!utterance) {
    return (
      <div className="flex min-h-[300px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-700/80 bg-slate-800/60 p-6 text-center">
        <Info className="mb-2 h-6 w-6 text-slate-400" />
        <p className="text-sm font-medium text-slate-200">Chưa chọn lượt thoại</p>
        <p className="mt-1 max-w-xs text-xs text-slate-400">
          Bấm vào một lượt thoại ở cột bên trái hoặc một đoạn trên trục cảm xúc để xem bằng chứng đa phương thức và chấm nhãn QA.
        </p>
      </div>
    )
  }

  const verdict = getPreviewVerdict(utterance)
  const conflictKind = getPreviewConflictKind(utterance)
  const metaKind = classifyMetadataKind(utterance)
  const textChangedInDraft = snapshotUtterance?.id === utterance.id && snapshotUtterance.text !== utterance.text
  const speakerChangedInDraft = snapshotUtterance?.id === utterance.id && snapshotUtterance.speaker !== utterance.speaker
  const modelInputEdited = utterance.textEdited || textChangedInDraft
  const canConfirmModelTop1 = Boolean(utterance.fused) && utterance.decision !== 'ABSTAIN' && !modelInputEdited
  const beta = unitMetric(utterance.gateBeta)
  const jsd = unitMetric(utterance.jsdCrossModal)
  const asr = unitMetric(utterance.asrConf)
  const reliability = unitMetric(utterance.reliabilityScore)
  const gateBetaPct = beta === null ? null : beta * 100

  return (
    <div className="space-y-3.5 text-xs">
      {/* Selected Utterance Context */}
      <div className="rounded-xl border border-slate-700/80 bg-slate-800/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="studio-num rounded bg-slate-700/80 px-1.5 py-0.5 font-mono text-xs font-medium text-slate-200">
              {utterance.id} · {formatSecondsClock(utterance.start)}–{formatSecondsClock(utterance.end)}
            </span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs font-medium text-white">
              {SPEAKER_LABEL_VI[utterance.speaker]}
            </span>
            {(provenance || metaKind === 'mock') && (
              <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-xs font-medium text-sky-300">
                {provenance ? PROVENANCE_LABEL_VI[provenance] : 'Nguồn cuộc gọi N/A'}{metaKind === 'mock' && provenance !== 'mock' ? ' · Metadata mô phỏng' : ''}
              </span>
            )}
          </div>
          {hasAudio && onSeekUtterance && (
            <Button type="button" size="sm" variant="outline" className="h-7 bg-card px-2 text-xs"
              title="Nghe từ đầu lượt này và tiếp tục các lượt sau" onClick={() => onSeekUtterance(utterance, 'continue')}>
              Nghe tiếp
            </Button>
          )}
          {onSeekUtterance && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onSeekUtterance(utterance)}
              className="h-7 gap-1 bg-card px-2 text-xs"
            >
              {hasAudio && <Play className="h-3 w-3" />} {hasAudio ? 'Nghe đoạn' : 'Tới mốc thời gian'}
            </Button>
          )}
        </div>

        <p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-200">
          {utterance.text.trim() ? (
            utterance.text
          ) : (
            <span className="inline-flex items-center gap-1 italic text-slate-400">
              <Volume2 className="h-3.5 w-3.5" /> [Không có transcript]
            </span>
          )}
        </p>

        {modelInputEdited && (
          <div className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-300">
            <div>
              <strong>Văn bản gốc (đầu vào mô hình):</strong>{' '}
              <span className="italic">
                {utterance.originalText == null ? 'N/A' : utterance.originalText === '' ? '[Trống]' : utterance.originalText}
              </span>
            </div>
            <div>Mô hình không chạy lại trên văn bản đã sửa; toàn bộ xác suất dưới đây là bằng chứng gốc.</div>
          </div>
        )}
        {(utterance.speakerEdited || speakerChangedInDraft) && (
          <p className="mt-1 text-xs text-slate-300">Vai gốc: {utterance.originalSpeaker ? SPEAKER_LABEL_VI[utterance.originalSpeaker] : 'N/A'}</p>
        )}
        {metaKind === 'mock' && <p className="mt-1 text-xs text-sky-300">Bằng chứng mô phỏng, không phải kết quả inference thật.</p>}
      </div>

      {/* Model Decision & Selective Conformal Banner */}
      <div
        className={`rounded-xl border p-3 ${
          utterance.decision === 'ABSTAIN'
            ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
            : utterance.decision === 'AUTO_ACCEPT'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-slate-700/80 bg-slate-800/60 text-slate-200'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold">
            {utterance.decision === 'ABSTAIN' ? (
              <ShieldAlert className="h-4 w-4 text-amber-300" />
            ) : (
              <Info className="h-4 w-4 text-slate-400" />
            )}
            <span>
              Quyết định mô hình:{' '}
              {utterance.decision === 'ABSTAIN'
                ? 'ABSTAIN (Từ chối tự động chốt)'
                : utterance.decision === 'AUTO_ACCEPT'
                  ? 'AUTO_ACCEPT (Mô hình tự chấp nhận)'
                  : `Không có (${metaKind})`}
            </span>
          </div>
          <span className="rounded bg-card px-1.5 py-0.5 text-xs font-medium text-slate-300">
            Metadata: {metaKind}
          </span>
        </div>

        <div className="mt-1.5 space-y-1 text-xs">
          <div>
            <span className="font-medium">Tập dự đoán Conformal (LAC):</span>{' '}
            <span className="font-semibold">{formatConformalSetVi(utterance.conformalSet)}</span>
          </div>
          {utterance.decision === 'ABSTAIN' && <div>{getAbstainReasonLabelVi(utterance.abstainReason)}</div>}
          {utterance.decision === 'ABSTAIN' && (
            <div className="text-amber-300">
              {!utterance.review.decision && !verdict.pending ? 'Ưu tiên thấp · chưa kết luận cảm xúc.' : verdict.pending ? 'Top-1 chỉ là bằng chứng tham khảo; cần QA chốt nhãn.' : 'Quyết định ABSTAIN gốc được giữ nguyên; kết luận QA hiển thị riêng.'}
            </div>
          )}
        </div>
      </div>

      {/* 3 Modality Probability Distributions (no fabrication on legacy) */}
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Phân bố xác suất đa phương thức (Bằng chứng mô hình gốc)
        </div>
        <ModalityDistributionRow title="Âm thanh (Acoustic)" prediction={utterance.acoustic} emptyLabel="Không có dự đoán âm thanh" />
        <ModalityDistributionRow
          title="Văn bản (Lexical)"
          prediction={utterance.lexical}
          emptyLabel={lexicalUnavailableLabel(utterance)}
        />
        <ModalityDistributionRow title="Hợp nhất (Fused)" prediction={utterance.fused} emptyLabel="Chưa có dự đoán tổng hợp" />
      </div>

      {/* Text Gate Beta + JSD + ASR Conf + Reliability */}
      <div className="space-y-2.5 rounded-xl border border-slate-700/80 bg-card p-3">
        <div>
          <div className="flex items-center justify-between">
            <span className="font-medium text-slate-200">Text gate β (trọng số nhánh văn bản)</span>
            <span className="studio-num font-mono font-semibold text-slate-100">
              {formatDecimal(beta, 3)}
            </span>
          </div>
          {gateBetaPct !== null && (
            <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-800/60" aria-hidden="true">
              <div className="h-full rounded-full bg-violet-500 transition-all" style={{ width: `${gateBetaPct}%` }} />
            </div>
          )}
          <p className="mt-1 text-xs text-slate-400">
            Trọng số trộn logit nhánh văn bản trong RA-ALSER (không phải tỷ lệ phần trăm đóng góp cảm xúc).
            {beta === 0 && ' · β = 0: trọng số trộn nhánh văn bản bằng 0.'}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2 border-t border-slate-700/80 pt-2.5 sm:grid-cols-3">
          <div className="rounded-lg bg-slate-800/60 p-2">
            <div className="text-xs text-slate-400">JSD (base-2 theo contract)</div>
            <div className="studio-num mt-0.5 font-mono text-sm font-semibold text-slate-100">
              {formatDecimal(jsd, 3)}
            </div>
            <div className="mt-0.5 break-words text-xs text-slate-400" title={utterance.jsdBasis ?? undefined}>
              {conflictKind === 'jsd'
                ? 'Có cảnh báo bất đồng (JSD được lưu)'
                : conflictKind === 'flag'
                  ? 'Cờ bất đồng mô hình'
                  : conflictKind === 'legacy'
                    ? 'Heuristic legacy'
                    : jsd === null ? 'Chưa có giá trị JSD' : 'Không có cảnh báo theo contract'}
            </div>
            <div className="mt-0.5 break-words text-xs text-slate-400">Cơ sở JSD: {utterance.jsdBasis ?? 'N/A'}</div>
            <div className="mt-0.5 text-xs text-slate-400">Cờ gốc: {utterance.conflictAlert === true ? 'Có' : utterance.conflictAlert === false ? 'Không' : 'N/A'}</div>
          </div>

          <div className="rounded-lg bg-slate-800/60 p-2">
            <div className="text-xs text-slate-400">Độ tin cậy ASR</div>
            <div
              className={`studio-num mt-0.5 font-mono text-sm font-semibold ${
                isLowAsrHeuristic(asr) ? 'text-amber-300' : 'text-slate-100'
              }`}
            >
              {formatPercent01(asr, 1)}
            </div>
            <div className="mt-0.5 text-xs text-slate-400">
              {asr === null ? 'N/A' : isLowAsrHeuristic(asr) ? `Dưới ngưỡng UI ${formatPercent01(UI_LOW_ASR_HEURISTIC_THRESHOLD, 0)}` : 'Không dưới ngưỡng UI'}
            </div>
          </div>

          <div className="rounded-lg bg-slate-800/60 p-2">
            <div className="text-xs text-slate-400">Reliability Score</div>
            <div className="studio-num mt-0.5 font-mono text-sm font-semibold text-slate-100">
              {formatDecimal(reliability, 3)}
            </div>
            <div className="mt-0.5 text-xs text-slate-400">Điểm chọn lọc · không phải xác suất đúng</div>
          </div>
        </div>
      </div>

      {/* Human Verdict Action Box (strictly separate from raw model prediction) */}
      <div className="space-y-2.5 rounded-xl border border-slate-700/80 bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-slate-100">Kết luận của QA cho lượt này</span>
          {utterance.review.decision && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPatchUtterance(utterance.id, { decision: null })}
              className="text-xs text-slate-400 underline hover:text-slate-200 disabled:opacity-40"
            >
              Xóa kết luận QA
            </button>
          )}
        </div>

        <div className="rounded-lg bg-slate-800/60 px-2.5 py-2 text-xs text-slate-200">
          {utterance.review.decision ? (
            <span>
              Kết luận QA (đã lưu hoặc nháp): <strong>{utterance.review.decision === 'confirmed' ? 'Xác nhận mô hình' : 'Sửa / chốt nhãn'}</strong> →{' '}
              <strong className="text-slate-100">
                {verdict.humanEmotion ? EMOTION_LABEL_VI[verdict.humanEmotion] : 'N/A'}
              </strong>
            </span>
          ) : verdict.pending ? (
            <span className="flex items-center gap-1.5 font-medium text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Lượt này chưa có nhãn cuối. Bạn vẫn có thể hoàn tất QA cho cuộc gọi.
            </span>
          ) : (
            <span className="text-slate-400">Chưa có đánh giá thủ công từ QA.</span>
          )}
        </div>

        {/* Confirm model top-1 button (only when model actually concluded, i.e., not ABSTAIN) */}
        {canConfirmModelTop1 && (
          <Button
            type="button"
            size="sm"
            variant={utterance.review.decision === 'confirmed' ? 'default' : 'outline'}
            disabled={disabled}
            onClick={() => onPatchUtterance(utterance.id, buildEmotionVerdictPatch(utterance, utterance.fused!.emotion))}
            className="w-full justify-center gap-1.5 text-xs"
          >
            <Check className="h-3.5 w-3.5" />
            Xác nhận nhãn mô hình ({EMOTION_LABEL_VI[utterance.fused!.emotion]})
          </Button>
        )}

        <div>
          <div className="mb-1.5 text-xs text-slate-400">
            {utterance.decision === 'ABSTAIN'
              ? 'Chọn nhãn QA tường minh cho lượt ABSTAIN (có thể ngoài tập LAC):'
              : modelInputEdited ? 'Chọn nhãn QA dựa trên nội dung đã sửa:' : 'Chọn nhãn cảm xúc QA:'}
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {EMOTIONS.map((emo) => {
              const selected =
                (utterance.review.decision === 'corrected' && utterance.review.emotion === emo) ||
                (utterance.review.decision === 'confirmed' && utterance.fused?.emotion === emo)
              const inConformal = Array.isArray(utterance.conformalSet) && utterance.conformalSet.includes(emo)
              return (
                <button
                  key={emo}
                  type="button"
                  disabled={disabled}
                  aria-pressed={selected}
                  onClick={() => onPatchUtterance(utterance.id, buildEmotionVerdictPatch(utterance, emo, textChangedInDraft))}
                  className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-40 ${
                    selected
                      ? EMO_BTN_ACTIVE[emo]
                      : inConformal && utterance.decision === 'ABSTAIN'
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/10'
                        : 'border-slate-700/80 bg-card text-slate-200 hover:bg-slate-800/60'
                  }`}
                >
                  {EMOTION_LABEL_VI[emo]}
                </button>
              )
            })}
          </div>
        </div>

        {/* Per-utterance reviewer note */}
        <div className="space-y-1">
          <label htmlFor={`note-${utterance.id}`} className="text-xs font-medium text-slate-300">
            Ghi chú lượt thoại
          </label>
          <textarea
            id={`note-${utterance.id}`}
            rows={2}
            maxLength={2000}
            disabled={disabled}
            value={noteInput}
            onChange={(e) => {
              onPatchUtterance(utterance.id, { note: e.target.value })
            }}
            placeholder="VD: Giọng mỉa mai trái ngược câu chữ, cần đào tạo thêm..."
            className="w-full rounded-md border border-slate-700/80 px-2.5 py-1.5 text-xs text-slate-200 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:bg-slate-800/60"
          />
        </div>
      </div>
    </div>
  )
}