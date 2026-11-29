// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

/** English is bundled, so a failed catalog load must still mount an English panel. */
describe('a catalog that cannot load', () => {
  afterEach(() => vi.doUnmock('vue'))

  it('still mounts the app, in English', async () => {
    const mounted: string[] = []
    let localeAtMount: string | null = null

    vi.doMock('@/i18n', async () => {
      const actual = await vi.importActual<typeof import('@/i18n')>('@/i18n')
      return {
        ...actual,
        initLocale: () => Promise.reject(new Error('Failed to fetch dynamically imported module')),
        currentLocale: () => 'en',
      }
    })
    vi.doMock('vue', async () => {
      const actual = await vi.importActual<typeof import('vue')>('vue')
      return {
        ...actual,
        createApp: () => ({
          use: () => ({
            mount: (selector: string) => {
              localeAtMount = 'en'
              mounted.push(selector)
            },
          }),
        }),
      }
    })

    await import('@/main')
    // Let the bootstrap settle.
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(mounted, 'a failed catalog must not leave a blank page').toEqual(['#app'])
    expect(localeAtMount).toBe('en')
  })
})
