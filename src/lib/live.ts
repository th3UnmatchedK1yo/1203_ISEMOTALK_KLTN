import { requestJson, ApiError } from './api'
import type { Role, LiveTurn } from '../../shared/assist'
export type LiveMode = 'replay' | 'mic' | 'host' | 'join'
export type Side = 'unknown' | 'left' | 'right'
type Clip = { speaker: Role; pcm: Int16Array; start: number; audibleEnd: number }
export type Sample = LiveTurn & { delay: number; speechEndMs: number; cut: boolean; mode: 'mock' | 'real' }
type Update = {
  status?: string
  code?: string
  busy?: boolean
  message?: string
  level?: number
  dropped?: number
  turns?: Sample[]
  elapsed?: number
  stopped?: boolean
  joined?: boolean
  delays?: number[]
  skips?: number
}
const fail = (e: unknown) => (e instanceof Error ? e.message : 'Không thể mở phiên.')
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
export class LiveSession {
  private ctx?: AudioContext
  private peer?: RTCPeerConnection
  private muted = false
  private mic?: MediaStream
  private key = ''
  private ended = false
  private readyAt = 0
  private reading = false
  private inFlight = false
  private seq = 0
  private shift = 0
  private dropped = 0
  private drain = 0
  private started = 0
  private pending: Clip[] = []
  private nodes: AudioWorkletNode[] = []
  private timer?: number
  private abort = new AbortController()
  private jobs: number[] = []
  constructor(private update: (v: Update) => void) {}
  private send<T>(route: string, body: unknown = {}) {
    return requestJson<T>('/api/live/' + route, {
      method: 'POST',
      signal: this.abort.signal,
      headers: { 'Content-Type': 'application/json', 'X-Live-Key': this.key },
      body: JSON.stringify(body),
    })
  }
  private guard() {
    if (this.ended) throw Error('Đã dừng phiên.')
  }
  private async control() {
    try {
      if (this.ended) return
      const { answer } = await this.send<{ answer?: string }>('state')
      if (answer && this.peer && !this.peer.remoteDescription)
        await this.peer.setRemoteDescription({ type: 'answer', sdp: answer })
      if (!this.ended)
        this.jobs.push(
          window.setTimeout(
            () => void this.control(),
            this.peer && !this.peer.remoteDescription ? 1300 : 8000,
          ),
        )
    } catch (e) {
      this.stop(fail(e))
    }
  }
  private drop(message: string) {
    this.update({ message, dropped: ++this.dropped })
  }
  private async pump() {
    if (this.reading || this.ended) return
    this.reading = true
    this.update({ busy: true })
    while (this.pending.length && !this.ended) {
      const delayUntil = this.readyAt - performance.now()
      if (delayUntil > 0) await wait(delayUntil)
      if (this.ended) return
      const clip = this.pending.shift()!
      const lag = this.ctx!.currentTime - clip.audibleEnd
      if (lag > 10) {
        this.drop('Worker chậm. Bỏ đoạn đã chờ quá 10 giây.')
        continue
      }
      this.inFlight = true
      this.readyAt = performance.now() + 1050
      try {
        const result = await requestJson<{
          turns: Omit<LiveTurn, 'id' | 'speaker'>[]
          mode: 'real' | 'mock'
        }>('/api/live/clip', {
          method: 'POST',
          signal: this.abort.signal,
          headers: { 'X-Live-Key': this.key, 'Content-Type': 'application/octet-stream' },
          body: new Blob(
            [new Uint8Array(clip.pcm.buffer, clip.pcm.byteOffset, clip.pcm.byteLength).slice()],
            { type: 'application/octet-stream' },
          ),
        })
        if (this.ended) return
        const delay = Math.max(0, Math.round((this.ctx!.currentTime - clip.audibleEnd) * 1000))
        const receivedAt = performance.now()
        const audioTime = this.ctx!.currentTime
        const startOffset = clip.start - this.shift
        this.update({
          turns: result.turns.map((t, i) => ({
            ...t,
            id: 't' + ++this.seq,
            speaker: clip.speaker,
            start: Math.max(0, t.start + startOffset),
            end: Math.max(0, t.end + startOffset),
            // The last turn uses the worklet's end of voiced audio. Earlier turns use worker bounds.
            speechEndMs: receivedAt - 1000 * (audioTime - (i === result.turns.length - 1
              ? clip.audibleEnd : Math.min(clip.audibleEnd, clip.start + t.end))),
            cut: i === result.turns.length - 1 && clip.pcm.length === 96000,
            delay,
            mode: result.mode,
          })),
          delays: [delay],
        })
      } catch (e) {
        if (this.ended) return
        if (e instanceof ApiError && [401, 403, 410].includes(e.status)) {
          this.stop(e.message)
          return
        }
        this.drop(
          e instanceof ApiError && e.status === 429
            ? 'Worker bận hoặc hết hạn mức. Đã bỏ qua một đoạn.'
            : 'Đoạn không có lời hoặc worker từ chối xử lý.',
        )
      } finally {
        this.inFlight = false
      }
    }
    this.reading = false
    if (!this.ended) {
      this.update({ busy: false })
      if (this.drain === -1) this.stop('Đã phân tích hết phần phát lại.')
    }
  }
  private bind(source: AudioNode, speaker: Role) {
    const node = new AudioWorkletNode(this.ctx!, 'voice-frame', {
      channelCount: 1,
      channelCountMode: 'explicit',
    })
    source.connect(node)
    // The processor emits no audible output. Connect a silent node to keep the graph rendering.
    node.connect(this.ctx!.destination)
    this.nodes.push(node)
    node.onprocessorerror = () => this.stop('Không xử lý được tín hiệu micro.')
    node.port.onmessage = ({ data }) => {
      if (this.ended) return
      if ('level' in data) {
        this.update({ level: data.level })
        return
      }
      if (data.flushed) {
        if (--this.drain === 0) {
          this.drain = -1
          if (!this.reading) this.stop('Đã phát xong.')
        }
        return
      }
      if (this.pending.length >= 3) {
        this.drop('Hàng chờ đã đầy. Bỏ qua một đoạn để giữ nhịp.')
        return
      }
      this.pending.push({ ...data, speaker })
      void this.pump()
    }
  }
  private resetTime() {
    this.shift = this.ctx!.currentTime
    this.started = performance.now()
    this.timer = window.setInterval(() => {
      const elapsed = Math.floor((performance.now() - this.started) / 1000)
      this.update({ elapsed })
      if (elapsed >= 600) this.stop('Đã hết 10 phút.')
    }, 500)
  }
  private async signal() {
    const p = this.peer!
    if (p.iceGatheringState !== 'complete')
      await new Promise<void>((resolve, reject) => {
        const deadline = window.setTimeout(
          () => reject(Error('Không lấy được địa chỉ mạng. Thử lại trên cùng Wi-Fi.')),
          8000,
        )
        p.onicegatheringstatechange = () => {
          if (p.iceGatheringState === 'complete') {
            clearTimeout(deadline)
            resolve()
          }
        }
      })
    this.guard()
    if (!p.localDescription?.sdp?.includes('a=candidate:'))
      throw Error('Thiếu địa chỉ kết nối. Thử cùng mạng nội bộ hoặc chế độ một micro.')
    return p.localDescription.sdp
  }
  async start(mode: LiveMode, code: string, file: File | null, side: Side) {
    try {
      const ctx = (this.ctx = new AudioContext())
      if (ctx.sampleRate < 16000) throw Error('Thiết bị cần hỗ trợ ít nhất 16 kHz.')
      await ctx.resume()
      this.guard()
      if (mode !== 'join') await ctx.audioWorklet.addModule('/voice-v1.js')
      this.guard()
      this.jobs.push(
        window.setTimeout(() => this.stop('Hết thời gian chờ hoặc phiên đã đủ 10 phút.'), 600000),
      )
      if (mode === 'replay') {
        if (!file || !file.name.toLowerCase().endsWith('.wav') || file.size > 60000000)
          throw Error('Cần tệp WAV tối đa 60 MB.')
        const buffer = await ctx.decodeAudioData(await file.arrayBuffer())
        this.guard()
        if (buffer.duration > 540 || buffer.numberOfChannels > 2 || buffer.duration < 1)
          throw Error('Chọn WAV 1–540 giây, tối đa hai kênh.')
        if (side !== 'unknown' && buffer.numberOfChannels !== 2)
          throw Error('Tệp mono. Chọn Chưa rõ vai để phát.')
        const source = ctx.createBufferSource()
        source.buffer = buffer
        await this.openRoom()
        this.guard()
        this.resetTime()
        if (side === 'unknown') this.bind(source, 'unknown')
        else {
          const split = ctx.createChannelSplitter(2)
          source.connect(split)
          for (let i = 0; i < 2; i++) {
            const tap = ctx.createGain()
            split.connect(tap, i)
            this.bind(tap, (side === 'left') === (i === 0) ? 'agent' : 'customer')
          }
        }
        source.connect(ctx.destination)
        source.onended = () => {
          if (this.ended) return
          this.update({ status: 'Đang hoàn tất' })
          this.drain = this.nodes.length
          for (const node of this.nodes) node.port.postMessage('flush')
        }
        source.start()
        this.update({ status: 'Đang phát 1×', joined: true })
        return
      }
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      })
      if (this.ended) {
        mic.getTracks().forEach((t) => t.stop())
        return
      }
      this.mic = mic
      this.mute(this.muted)
      mic.getAudioTracks()[0].onended = () => this.stop('Micro đã ngắt.')
      if (mode === 'mic') {
        await this.openRoom()
        this.guard()
        this.resetTime()
        this.bind(ctx.createMediaStreamSource(mic), 'unknown')
        this.update({ status: 'Đang nghe micro', joined: true })
        return
      }
      const peer = (this.peer = new RTCPeerConnection({ iceServers: [] }))
      mic.getAudioTracks().forEach((t) => peer.addTrack(t, mic))
      let remote: MediaStreamAudioSourceNode | undefined,
        bound = false
      const connect = () => {
        if (this.ended || bound || !remote || peer.connectionState !== 'connected') return
        bound = true
        remote.connect(ctx.destination)
        if (mode === 'host') {
          this.bind(remote, 'customer')
          this.bind(ctx.createMediaStreamSource(mic), 'agent')
        }
      }
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'connected' && !this.ended) {
          connect()
          this.update({ status: 'Đã kết nối', joined: true, code: '' })
        } else if (['failed', 'closed', 'disconnected'].includes(peer.connectionState))
          this.stop('Đã ngắt kết nối hai máy.')
      }
      peer.ontrack = (e) => {
        if (this.ended) return
        remote = ctx.createMediaStreamSource(new MediaStream([e.track]))
        connect()
        e.track.onended = () => this.stop('Bên kia đã rời cuộc gọi.')
      }
      this.resetTime()
      if (mode === 'host') {
        await peer.setLocalDescription(await peer.createOffer())
        await this.openRoom(await this.signal())
        this.update({ status: 'Chờ khách tham gia' })
      } else {
        const join = await this.send<{ key: string; offer: string }>('join', { id: code.trim() })
        this.key = join.key
        await peer.setRemoteDescription({ type: 'offer', sdp: join.offer })
        await peer.setLocalDescription(await peer.createAnswer())
        await this.send('answer', { answer: await this.signal() })
        if (peer.connectionState !== 'connected') this.update({ status: 'Đang ghép máy' })
        void this.control()
      }
      this.jobs.push(
        window.setTimeout(() => {
          if (peer.connectionState !== 'connected')
            this.stop('Chưa kết nối được. Dùng cùng Wi-Fi có hỗ trợ kết nối ngang hàng.')
        }, 120000),
      )
    } catch (e) {
      this.stop(fail(e))
    }
  }
  private async openRoom(offer?: string) {
    const r = await this.send<{ id: string; key: string }>('start', { offer })
    this.key = r.key
    if (offer) this.update({ code: r.id })
    void this.control()
  }
  mute(on: boolean) {
    this.muted = on
    this.mic?.getAudioTracks().forEach((t) => (t.enabled = !on))
  }
  stop(message = 'Đã kết thúc.') {
    if (this.ended) return
    this.ended = true
    this.abort.abort()
    this.jobs.forEach((t) => clearTimeout(t))
    clearInterval(this.timer)
    this.peer?.close()
    this.mic?.getTracks().forEach((t) => t.stop())
    this.nodes.forEach((n) => {
      n.port.close()
      n.disconnect()
    })
    void this.ctx?.close().catch(() => {})
    if (this.key)
      void fetch('/api/live/end', {
        method: 'POST',
        keepalive: true,
        headers: { 'X-Live-Key': this.key },
      }).catch(() => {})
    this.update({
      status: message,
      stopped: true,
      busy: false,
      code: '',
      level: 0,
      skips: this.pending.length + Number(this.inFlight),
    })
  }
}
