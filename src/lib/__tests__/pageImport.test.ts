import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { holdPageReload, importPage } from '../pageImport'

const missing = new TypeError('Failed to fetch dynamically imported module: /assets/StudyPage-old.js')
const fail = () => Promise.reject(missing)
const reload = vi.fn()
const memory = new Map<string, string>()

beforeEach(() => {
  memory.clear()
  reload.mockClear()
  vi.stubGlobal('window', {
    location: { href: 'https://studio.test/calls/PRIVATE', reload },
    navigator: { onLine: true },
    sessionStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
      removeItem: (key: string) => memory.delete(key),
    },
  })
})
afterEach(() => vi.unstubAllGlobals())

it('only recovers once for a broken lazy page until that page succeeds', async () => {
  await expect(importPage('StudyPage', fail)).rejects.toBe(missing)
  await importPage('LivePage', async () => 1)
  await expect(importPage('StudyPage', fail)).rejects.toBe(missing)
  expect(reload).toHaveBeenCalledTimes(1)
  expect([...memory]).toEqual([['isemotalk:chunk-retry:StudyPage', '1']])
  expect(await importPage('StudyPage', async () => 42)).toBe(42)
  expect(memory.size).toBe(0)
  await expect(importPage('StudyPage', fail)).rejects.toBe(missing)
  expect(reload).toHaveBeenCalledTimes(2)
})

it('blocks even if editing starts during the import, until all editors release', async () => {
  const task = importPage('CallsPage', fail)
  const draft = holdPageReload(),
    inline = holdPageReload()
  try {
    await expect(task).rejects.toBe(missing)
    draft()
    await expect(importPage('CallsPage', fail)).rejects.toBe(missing)
    expect(memory.size).toBe(0)
    expect(reload).not.toHaveBeenCalled()
  } finally {
    draft()
    inline()
  }
  await expect(importPage('CallsPage', fail)).rejects.toBe(missing)
  expect(reload).toHaveBeenCalledOnce()
})

it('does not refresh other errors, a superseded page, offline clients or blocked storage', async () => {
  await expect(
    importPage('StudyPage', async () => {
      throw Error('Failed to fetch')
    }),
  ).rejects.toThrow()
  await expect(
    importPage('StudyPage', async () => {
      window.location.href += '#other'
      throw missing
    }),
  ).rejects.toBe(missing)
  Object.assign(window.navigator, { onLine: false })
  await expect(importPage('StudyPage', fail)).rejects.toBe(missing)
  Object.assign(window.navigator, { onLine: true })
  window.sessionStorage.setItem = () => {
    throw Error('Storage disabled')
  }
  await expect(importPage('StudyPage', fail)).rejects.toBe(missing)
  expect(reload).not.toHaveBeenCalled()
})
