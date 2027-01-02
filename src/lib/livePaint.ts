import { quantile, type Rating } from '../../shared/assist'

export function watchPaint(store: Map<string, number>) {
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('element'))
    return
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const e = entry as PerformanceEntry & { identifier: string; renderTime: number; intersectionRect: DOMRectReadOnly }
      if (!e.identifier?.startsWith('assist-') || !(e.renderTime > 0) || !(e.intersectionRect?.height > 0)) continue
      if (!store.has(e.identifier)) store.set(e.identifier, e.renderTime)
    }
  })
  observer.observe({ type: 'element', buffered: false })
  return () => observer.disconnect()
}

export function liveSummary(
  cards: { paintMs: number | null; cut: boolean; feedback: Rating | null }[],
  completed: number, dropped: number, unfinished: number,
) {
  const ms = cards.flatMap(c => c.paintMs === null || c.cut ? [] : [c.paintMs])
  const rated = cards.filter(c => c.feedback !== null)
  const attempts = completed + dropped + unfinished
  return {
    clock: 'AudioContext to ElementTiming renderTime',
    cards: cards.length,
    timed: ms.length,
    unobserved: cards.filter(c => c.paintMs === null).length,
    cut: cards.filter(c => c.cut).length,
    p50Ms: quantile(ms, .5), p95Ms: quantile(ms, .95),
    attempts,
    dropRate: attempts ? dropped / attempts : null,
    lossRate: attempts ? (dropped + unfinished) / attempts : null,
    rated: rated.length,
    nuisanceAmongRated: rated.length ? rated.filter(c => c.feedback !== 'useful').length / rated.length : null,
  }
}
