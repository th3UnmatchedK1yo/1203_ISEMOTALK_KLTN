// Only these generated eSpeak NG demonstration files may be published here.
export const samples = {
  a: 'e9f0241ec790bf41f081f61af49fde8347fd518cccd13884cd4f9a8bd12bcf6d',
  b: 'adb54a15c5f97a43f95551fb203fbcc672e01be8171c1dae3bbb61a91e19a611',
}
export const toneLabels = {
  neutral: 'Bình thường',
  happy: 'Vui',
  sad: 'Buồn',
  angry: 'Tức giận',
  abstain: 'Chưa đủ chắc chắn',
}
export type Tone = keyof typeof samples
export type ToneLabel = keyof typeof toneLabels
export function preview(data: unknown) {
  const rows = data as Record<Tone, { hash: string; label: ToneLabel }> | null
  if (
    !rows ||
    !(['a', 'b'] as const).every(
      (key) =>
        rows[key]?.hash === samples[key] &&
        typeof rows[key]?.label === 'string' &&
        Object.prototype.hasOwnProperty.call(toneLabels, rows[key].label),
    )
  )
    return null
  // Never return arbitrary properties from files or unfiltered worker diagnostics.
  return { a: rows.a.label, b: rows.b.label }
}
