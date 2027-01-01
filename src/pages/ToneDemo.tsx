import { useEffect, useState, useRef } from 'react'
import { Link } from 'react-router-dom'
import { Play, Pause, ArrowUpRight, Headphones } from 'lucide-react'
import { toneLabels, type Tone, type ToneLabel } from '../../shared/tone'
import { suggest, actions } from '../../shared/assist'
import { clock } from '../../shared/workflow'

const envelopes: Record<Tone, number[]> = {
  a: [
    43, 63, 62, 62, 61, 60, 57, 56, 60, 61, 46, 9, 9, 9, 9, 9, 9, 27, 31, 42, 76, 73, 47, 51, 53, 9, 9, 40,
    99, 63, 46, 45, 45, 42, 28, 51, 61, 42, 9, 12, 13, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
  ],
  b: [
    45, 64, 63, 64, 58, 55, 58, 59, 56, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 27, 32, 55, 79, 55, 53, 40, 9, 16,
    99, 73, 45, 42, 42, 39, 36, 63, 41, 9, 12, 13, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
  ],
}
const keys = ['a', 'b'] as const
const script = [
  {
    id: '1',
    speaker: 'customer' as const,
    start: 18,
    end: 24,
    text: 'Chị đã gọi ba lần rồi mà vẫn chưa được xử lý.',
  },
  { id: '2', speaker: 'agent' as const, start: 31, end: 36, text: 'Em sẽ liên hệ lại trong vòng 24 giờ.' },
].map((t) => ({ ...t, emotion: null, decision: 'ABSTAIN' as const, confidence: null, conflict: false }))

export function ToneDemo() {
  const [selected, pick] = useState<Tone>('a')
  const [playing, play] = useState(false),
    [progress, setProgress] = useState(0)
  const [heard, listen] = useState<Partial<Record<Tone, boolean>>>({})
  const [guesses, guess] = useState<Partial<Record<Tone, ToneLabel>>>({})
  const [result, reveal] = useState<Record<Tone, ToneLabel> | null>()
  const [error, warn] = useState(false)
  const player = useRef<HTMLAudioElement | null>(null)
  useEffect(
    () => () => {
      player.current?.pause()
    },
    [],
  )
  function start(key: Tone) {
    const a = player.current
    if (a && playing && key === selected) {
      a.pause()
      play(false)
      return
    }
    a?.pause()
    warn(false)
    const audio = new Audio('/tone-' + key + '.wav')
    player.current = audio
    pick(key)
    play(true)
    setProgress(0)
    audio.ontimeupdate = () => {
      if (player.current === audio && audio.duration) setProgress(audio.currentTime / audio.duration)
    }
    audio.onended = () => {
      if (player.current === audio) {
        play(false)
        listen((old) => ({ ...old, [key]: true }))
      }
    }
    void audio.play().catch(() => {
      if (player.current === audio) {
        warn(true)
        play(false)
      }
    })
  }
  async function choose(label: ToneLabel) {
    guess((old) => ({ ...old, [selected]: label }))
    if (result !== undefined) return
    try {
      const res = await fetch('/demo-tones-v1.json', { cache: 'no-store' })
      const json = await res.json()
      reveal(
        keys.every((k) => typeof json?.[k] === 'string' && Object.prototype.hasOwnProperty.call(toneLabels, json[k])) ? json : null,
      )
    } catch {
      reveal(null)
    }
  }
  return (
    <div className="ear-card">
      <small>
        <Headphones size={16} /> GIỌNG TỔNG HỢP · CÙNG MỘT CÂU
      </small>
      <blockquote>“Ừ, vậy cũng được.”</blockquote>
      {keys.map((k) => (
        <button className="ear-track" key={k} onClick={() => start(k)} aria-pressed={selected === k}>
          {selected === k && playing ? <Pause size={18} /> : <Play size={18} />} Giọng {k.toUpperCase()}
          <span aria-hidden>
            {envelopes[k].map((n, i) => (
              <i
                key={i}
                style={{
                  height: n + '%',
                  opacity: selected === k && i / envelopes[k].length < progress ? 1 : 0.35,
                }}
              />
            ))}
          </span>
        </button>
      ))}
      {error && <p role="alert">Không phát được tệp. Thử lại khi kết nối ổn định.</p>}
      <p>
        {heard[selected] ? 'Bạn nghe thấy cảm xúc nào?' : 'Nghe hết một mẫu rồi chọn cảm xúc bạn cảm nhận.'}
      </p>
      <div className="ear-options">
        {(Object.keys(toneLabels) as ToneLabel[]).map((k) => (
          <button
            key={k}
            disabled={!heard[selected]}
            aria-pressed={guesses[selected] === k}
            onClick={() => void choose(k)}
          >
            {toneLabels[k]}
          </button>
        ))}
      </div>
      {guesses[selected] && (
        <p role="status">
          {result
            ? 'Mô hình trên bản ghi ' + selected.toUpperCase() + ' · ' + toneLabels[result[selected]]
            : result === undefined
              ? 'Đang đọc kết quả…'
              : 'Chưa có dự đoán đã xác minh cho mẫu này.'}{' '}
          Cảm xúc chưa cho biết vấn đề đã được giải quyết.
        </p>
      )}
    </div>
  )
}
export function LiveIntro({ signedIn }: { signedIn: boolean }) {
  const [index, show] = useState(0)
  const cue = suggest(script.slice(0, index + 1)).slice(-1)[0]
  const line = script[index]
  return (
    <div className="ear-card">
      <small>CUỘC GỌI MINH HỌA · {clock(line.start)}</small>
      <blockquote>“{line.text}”</blockquote>
      {cue && (
        <div className="ear-hint">
          <strong>{actions[cue.action][0]}</strong>
          <p>{actions[cue.action][1]}</p>
          <small>Căn cứ từ lời thoại · Chưa chốt cảm xúc</small>
        </div>
      )}
      <div className="ear-options">
        {['01 · Khách gọi lại', '02 · Nhân viên hẹn'].map((t, i) => (
          <button key={t} aria-pressed={index === i} onClick={() => show(i)}>
            {t}
          </button>
        ))}
      </div>
      <Link className="story-next" to={signedIn ? '/live' : '/login'}>
        {signedIn ? 'Mở phòng trực tiếp' : 'Đăng nhập để thử Live'} <ArrowUpRight size={17} />
      </Link>
    </div>
  )
}
