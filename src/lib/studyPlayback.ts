// The media element merges overlapping playback ranges and excludes skipped time.
export function playbackAt(played: TimeRanges, position: number) {
  let total = 0
  let includesPosition = false
  for (let i = 0; i < played.length; i++) {
    const start = played.start(i)
    const end = played.end(i)
    if (end <= start) continue
    total += end - start
    // Evidence is saved to hundredths of a second.
    if (position >= start - 0.005 && position <= end + 0.005) includesPosition = true
  }
  const heardSeconds = Math.round(total * 100) / 100
  return { heardSeconds, canMark: heardSeconds > 0 && includesPosition }
}
