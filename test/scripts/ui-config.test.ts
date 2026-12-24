import type { Plugin, UserConfig } from 'vite'
import { expect, it } from 'vitest'
import { createUiConfig } from '../../uis/vite.shared'

const names = (plugins: unknown): string[] => (plugins as unknown[]).flat(9).filter(Boolean).map(plugin => (plugin as Plugin).name)

/** The precompiler cannot read a template as Vue compiles it for dev: with it on, `pnpm dev` is a blank page. */
it.each([['build', true], ['serve', false]] as const)('precompiles the schemas for %s: %s', async (command, on) => {
  const resolve = createUiConfig('/repo/uis/stock/') as unknown as (env: { command: string, mode: string }) => UserConfig
  const config = resolve({ command, mode: 'test' })
  expect(names(await Promise.all((config.plugins ?? []).flat(9))).some(name => name.startsWith('arktype'))).toBe(on)
  expect((config.resolve!.alias as Record<string, string>)['#src/shared/lazy']!.endsWith('uis/precompiled-lazy.ts')).toBe(on)
})
