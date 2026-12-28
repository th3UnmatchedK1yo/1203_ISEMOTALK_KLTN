import { expect, it } from 'vitest'
import { playbackAt } from '../studyPlayback'

function ranges(...intervals: [number, number][]): TimeRanges {
  return { length: intervals.length, start: i => intervals[i][0], end: i => intervals[i][1] }
}

it('blocks unplayed, skipped and zero-length evidence in audio-only reviews', () => {
  expect(playbackAt(ranges(), 0).canMark).toBe(false)
  expect(playbackAt(ranges([0, 0], [20, 20.001]), 20).canMark).toBe(false)
  expect(playbackAt(ranges([0, 3], [5, 9]), 4)).toEqual({ heardSeconds: 7, canMark: false })
})

it('accepts a previously played marker including the rounded playback boundary', () => {
  const heard = ranges([0, 1], [3, 5.006])
  expect(playbackAt(heard, 0).canMark).toBe(true)
  expect(playbackAt(heard, 5.01)).toEqual({ heardSeconds: 3.01, canMark: true })
})
