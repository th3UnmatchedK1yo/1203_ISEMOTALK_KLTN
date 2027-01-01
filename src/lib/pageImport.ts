import { useLayoutEffect } from 'react'

// Keep the draft in its editor. Never serialize notes, call IDs or URLs to storage.
const blockers = new Set<symbol>()
export function holdPageReload() {
  const key = Symbol()
  blockers.add(key)
  return () => {
    blockers.delete(key)
  }
}

export function usePreventPageReload(active: boolean) {
  useLayoutEffect(() => (active ? holdPageReload() : undefined), [active])
}

function chunkFailure(error: unknown) {
  if (!(error instanceof Error)) return false
  return (
    error.name === 'ChunkLoadError' ||
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed|Unable to preload CSS for/i.test(
      error.message,
    )
  )
}

// Scope recovery to the lazy import itself. A render failure or an API error must
// never trigger a navigation. Clear the guard only after that same page loads.
export async function importPage<T>(page: string, load: () => Promise<T>): Promise<T> {
  if (typeof window === 'undefined') return load()
  const url = window.location.href
  const key = 'isemotalk:chunk-retry:' + page
  let module: T
  try {
    module = await load()
  } catch (error) {
    if (
      chunkFailure(error) &&
      !blockers.size &&
      url === window.location.href &&
      window.navigator.onLine !== false
    ) {
      try {
        const storage = window.sessionStorage
        if (storage.getItem(key) === null) {
          storage.setItem(key, '1')
          if (storage.getItem(key) === '1') window.location.reload()
        }
      } catch {
        // A reload without a persistent guard can loop in private browsing.
      }
    }
    throw error
  }
  try {
    window.sessionStorage.removeItem(key)
  } catch {
    // Storage is optional on successful loads.
  }
  return module
}
