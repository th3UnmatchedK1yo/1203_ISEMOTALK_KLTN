import { useEffect, useRef, useState } from 'react'
import { Pause, Play, RotateCcw, X } from 'lucide-react'
import { clock } from '../../shared/workflow'
import { demo } from '@/lib/studyExample'

const captions = [
  'Một khách hàng gọi để hỏi về khoản tiền bị trừ hai lần.',
  'Nhân viên đề nghị khách đợi đến tuần sau.',
  'Khách đồng ý chờ, hay chỉ muốn kết thúc cuộc gọi?',
  'Đã có lời hẹn. Còn việc hoàn tiền thì sao?',
]

// A visual cue for each turn. These are narrative symbols, not signal measurements.
const symbols = [
  'M47 14H24V44H56V21H31V52H63V21H56 M37 29H51 M37 36H47 M83 14H72V44H104V21H79V52H111V21H104 M85 29H99 M85 36H95',
  'M54 8V18 M82 8V18 M42 27H94 M46 13H90Q94 13 94 17V50Q94 54 90 54H46Q42 54 42 50V17Q42 13 46 13 M55 40H81 M74 34L81 40L74 46',
  'M15 32H35L40 24L45 41L52 13L58 50L64 24L71 35L78 32H87 M99 24C99 12 119 13 117 25C116 32 107 31 107 40 M107 48V49',
  'M42 30A22 22 0 1 1 42 31 M64 14V30L52 23 M88 44H115 M106 35L115 44L106 53',
]
function SceneSymbol({ turn }: { turn: number }) {
  return (
    <svg
      aria-hidden="true"
      className="scene-symbol"
      fill="none"
      viewBox="0 0 136 64"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={symbols[turn]} pathLength={1} />
    </svg>
  )
}

// CSS owns scene timing so the subtitle and progress stay in sync on pause.
export function CallStory({ paused }: { paused: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, show] = useState(false)
  const [index, select] = useState(0)
  const [playing, play] = useState(false)
  const [ended, finish] = useState(false)
  const line = demo.turns[index]
  useEffect(() => {
    if (!open) return
    const stopInBackground = () => {
      if (document.hidden) play(false)
    }
    document.addEventListener('visibilitychange', stopInBackground)
    return () => document.removeEventListener('visibilitychange', stopInBackground)
  }, [open])
  function jump(to: number, run: boolean) {
    select(to)
    play(run)
    finish(false)
  }
  return (
    <>
      <button
        type="button"
        className="story-preview"
        onClick={() => {
          jump(0, !paused && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
          show(true)
          dialog.current?.showModal()
        }}
      >
        <Play size={14} fill="currentColor" /> Xem diễn biến
      </button>
      <dialog
        className="story-film"
        ref={dialog}
        aria-label="Diễn biến cuộc gọi mẫu"
        onClose={() => {
          show(false)
          play(false)
        }}
      >
        {open && (
          <div className={'story-scene ' + line.speaker + (playing ? ' playing' : '')}>
            <div className="speaker-light" aria-hidden="true" />
            <div className="story-controls">
              <span>Hội thoại hư cấu · Không âm thanh</span>
              <button onClick={() => dialog.current?.close()} aria-label="Đóng diễn biến">
                <X />
              </button>
            </div>
            <div key={index} className="story-lines" aria-live="polite" aria-atomic="true">
              <SceneSymbol turn={index} />
              <div className="story-kicker">
                {line.speaker === 'agent' ? 'Nhân viên' : 'Khách hàng'} · {clock(line.start)}
              </div>
              <blockquote>“{line.text}”</blockquote>
              <div>{captions[index]}</div>
            </div>
            <div className="story-film-nav">
              <button
                aria-label={ended ? 'Xem lại từ đầu' : playing ? 'Tạm dừng diễn biến' : 'Phát diễn biến'}
                onClick={() => (ended ? jump(0, true) : play(!playing))}
              >
                {ended ? <RotateCcw /> : playing ? <Pause /> : <Play />}
              </button>
              {demo.turns.map((t, i) => (
                <button
                  key={t.id}
                  aria-current={i === index ? 'step' : undefined}
                  aria-label={'Xem lượt ' + clock(t.start)}
                  onClick={() => jump(i, false)}
                >
                  <span>{clock(t.start)}</span>
                  <i>
                    {i === index && !ended ? (
                      <b
                        onAnimationEnd={() => {
                          if (index + 1 < demo.turns.length) jump(index + 1, true)
                          else {
                            finish(true)
                            play(false)
                          }
                        }}
                      />
                    ) : i < index || ended ? (
                      <strong />
                    ) : null}
                  </i>
                </button>
              ))}
            </div>
          </div>
        )}
      </dialog>
    </>
  )
}
