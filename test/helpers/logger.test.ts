import { LogLevels } from 'consola'
import { describe, expect, it, vi } from 'vitest'

/** `createConsola({ level: undefined })` uses consola's default, so the module is re-imported per mode. */
async function loggerWith(development: boolean) {
  vi.resetModules()
  vi.doMock('std-env', () => ({ isDevelopment: development }))
  const { logger } = await import('#src/helpers/logger.js')
  return logger
}

describe('the shared logger', () => {
  it('logs debug in development, and stays at the default level otherwise', async () => {
    expect((await loggerWith(true)).level).toBe(LogLevels.debug)
    expect((await loggerWith(false)).level).toBe(LogLevels.info)
  })

  it('is a consola instance a caller can use', async () => {
    const logger = await loggerWith(false)
    expect(typeof logger.info).toBe('function')
    expect(typeof logger.error).toBe('function')
  })
})
