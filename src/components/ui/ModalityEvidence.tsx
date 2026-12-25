import { cn } from '@/lib/utils'
import type { EmotionType, AgreementLevel } from '@/types'
import { EMOTION_LABELS } from '@/types'
import { EmotionBadge } from './EmotionBadge'
import { ReliabilityBadge } from './ReliabilityBadge'

interface ModalityEvidenceProps {
  acousticEmotion: EmotionType
  acousticConfidence: number
  lexicalEmotion: EmotionType
  lexicalConfidence: number
  fusedEmotion: EmotionType
  fusedConfidence: number
  agreement: AgreementLevel
  expanded?: boolean
  onToggle?: () => void
  className?: string
}

export function ModalityEvidence({
  acousticEmotion,
  acousticConfidence,
  lexicalEmotion,
  lexicalConfidence,
  fusedEmotion,
  fusedConfidence,
  agreement,
  expanded = false,
  onToggle,
  className,
}: ModalityEvidenceProps) {
  const hasConflict = agreement === 'conflict'
  // margin

  return (
    <div className={cn('space-y-2', className)}>
      {/* Collapsed view */}
      <div 
        className={cn(
          'flex items-center gap-2 cursor-pointer select-none',
          hasConflict && 'text-red-700'
        )}
        onClick={onToggle}
      >
        <EmotionBadge emotion={fusedEmotion} confidence={fusedConfidence} showConfidence size="sm" />
        {hasConflict && (
          <span className="text-xs text-red-600 flex items-center gap-0.5">
            <span>⚠</span>
            <span>Bất đồng</span>
          </span>
        )}
        {expanded && <span className="text-xs text-muted-foreground ml-auto">▲</span>}
        {!expanded && <span className="text-xs text-muted-foreground ml-auto">▼</span>}
      </div>

      {/* Expanded view */}
      {expanded && (
        <div className="bg-slate-50 rounded-lg p-3 space-y-2 text-sm">
          {/* Evidence breakdown */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-slate-600 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                Âm thanh
              </span>
              <div className="flex items-center gap-2">
                <span className={cn(
                  hasConflict && acousticEmotion !== lexicalEmotion ? 'font-semibold' : ''
                )}>
                  {EMOTION_LABELS[acousticEmotion]}
                </span>
                <span className="text-slate-500">{Math.round(acousticConfidence)}%</span>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-600 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                Văn bản
              </span>
              <div className="flex items-center gap-2">
                <span className={cn(
                  hasConflict && acousticEmotion !== lexicalEmotion ? 'font-semibold' : ''
                )}>
                  {EMOTION_LABELS[lexicalEmotion]}
                </span>
                <span className="text-slate-500">{Math.round(lexicalConfidence)}%</span>
              </div>
            </div>
          </div>

          {/* Divider */}
          <div className="border-t border-slate-200 my-2"></div>

          {/* Agreement indicator */}
          <div className="flex items-center justify-between">
            <span className="text-slate-600">Độ đồng thuận</span>
            <ReliabilityBadge agreement={agreement} size="sm" />
          </div>

          {/* Additional info */}
          {hasConflict && (
            <div className="text-xs text-slate-500 mt-2 p-2 bg-amber-50 rounded">
              Mô hình âm thanh và văn bản đưa ra dự đoán khác nhau. Cần người đánh giá xác nhận.
            </div>
          )}
        </div>
      )}
    </div>
  )
}
