// Process just the rendered samples, including for file replay. A fixed 20 ms energy detector,
// 160 ms pre-roll, 460 ms hangover, hard cut at 6 s. The worker applies its own VAD as well.
class VoiceFrame extends AudioWorkletProcessor {
  constructor() {
    super()
    this.energy = 0
    this.value = this.count = this.phase = this.frames = this.cursor = this.quiet = 0
    this.active = false
    this.block = new Int16Array(96000)
    this.port.onmessage = () => {
      if (this.active) this.emit(currentTime)
      this.port.postMessage({ flushed: true })
    }
  }
  emit(time) {
    const sound = this.block.slice(0, this.cursor)
    const audibleEnd = time - this.quiet * 0.02
    const pcm = this.cursor < 8000 ? new Int16Array(8000) : sound
    if (pcm !== sound) pcm.set(sound)
    this.port.postMessage({ pcm, start: time - this.cursor / 16000, audibleEnd }, [pcm.buffer])
    this.cursor = this.quiet = 0
    this.active = false
  }
  process(inputs) {
    const ch = inputs[0][0]
    if (!ch) return true
    for (let i = 0; i < ch.length; i++) {
      this.value += ch[i]
      this.count++
      this.phase += 16000
      if (this.phase < sampleRate) continue
      this.phase -= sampleRate
      const f = Math.max(-1, Math.min(1, this.value / this.count))
      this.count = this.value = 0
      this.block[this.cursor++] = Math.round(f * 32767)
      this.energy += f * f
      if (this.cursor % 320) continue
      const rms = Math.sqrt(this.energy / 320)
      this.energy = 0
      if (++this.frames % 5 === 0) this.port.postMessage({ level: rms })
      if (rms > 0.009) {
        this.quiet = 0
        this.active = true
      } else this.quiet++
      if (!this.active && this.cursor >= 2880) {
        this.block.copyWithin(0, 320, 2880)
        this.cursor -= 320
      }
      if (this.active && (this.cursor === 96000 || this.quiet >= 23))
        this.emit(currentTime + (i + 1) / sampleRate)
    }
    return true
  }
}
registerProcessor('voice-frame', VoiceFrame)
