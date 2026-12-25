import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ProbeResult } from './inference/client'

const exec = promisify(execFile)
/** Import of precomputed results must not send a VPS-local path to a remote inference worker.
 * Decode metadata and waveform locally, without running ASR/SER or replacing imported evidence. */
export async function probeImportedAudio(file: string, minSec: number, maxSec: number): Promise<ProbeResult & {decodedSeconds:number}> {
  const common = ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', 'wav,mp3,mov']
  let info: { format?: { duration?: string }; streams?: Array<{ duration?: string; channels?: number; sample_rate?: string }> }
  try {
    const result = await exec('ffprobe', [...common, '-select_streams', 'a:0', '-show_entries', 'format=duration:stream=duration,channels,sample_rate', '-of', 'json', '-i', file], { timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true })
    info = JSON.parse(result.stdout)
  } catch { throw new Error('Không đọc được audio nhập kèm. Cần FFprobe trên máy chạy Express và tệp WAV/MP3/M4A hợp lệ.') }
  const stream = info.streams?.[0]
  const duration = Number(info.format?.duration ?? stream?.duration)
  const channels = Number(stream?.channels)
  const sampleRate = Number(stream?.sample_rate)
  if (!Number.isFinite(duration) || duration < minSec || duration > maxSec || !Number.isSafeInteger(channels) || channels < 1 || !Number.isSafeInteger(sampleRate) || sampleRate < 1)
    throw new Error('Audio nhập kèm có thời lượng hoặc thông số không hợp lệ.')
  const rate = 400
  let samples: Buffer
  try {
    const result = await exec('ffmpeg', [...common, '-nostdin', '-i', file, '-map', '0:a:0', '-vn', '-t', String(maxSec + 0.1), '-ac', '1', '-ar', String(rate), '-f', 's16le', 'pipe:1'], { encoding: 'buffer', timeout: 120_000, maxBuffer: Math.ceil((maxSec + 1) * rate * 2) + 1024 * 1024, windowsHide: true })
    samples = result.stdout
  } catch { throw new Error('Không tạo được waveform audio nhập kèm. Cần FFmpeg trên máy chạy Express.') }
  const n = Math.floor(samples.length / 2)
  if (!n) throw new Error('Audio nhập kèm không có mẫu âm thanh.')
  const peaks = Array.from({ length: 400 }, (_, i) => {
    let peak = 0
    for (let j = Math.floor(i * n / 400); j < Math.floor((i + 1) * n / 400); j++) peak = Math.max(peak, Math.abs(samples.readInt16LE(j * 2)))
    return peak / 32768
  })
  return { duration, channels, sampleRate, peaks, decodedSeconds:n/rate }
}
