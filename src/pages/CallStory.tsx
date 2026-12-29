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
            <div className="story-controls">
              <span>Hội thoại hư cấu · Không âm thanh</span>
              <button onClick={() => dialog.current?.close()} aria-label="Đóng diễn biến">
                <X />
              </button>
            </div>
            <div key={index} className="story-lines" aria-live="polite" aria-atomic="true">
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
