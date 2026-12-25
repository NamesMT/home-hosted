import { describe, expect, it } from 'vitest'
import { joinStepLine, splitStepLine } from '#src/shared/step-line'

function words(line: string): unknown {
  const split = splitStepLine(line)
  return Array.isArray(split) ? split.map(word => word.text) : split
}

describe('a deploy step on one line', () => {
  it('splits on spaces, keeps what quotes group, and leaves backslashes alone', () => {
    expect(words('  pnpm   install --frozen-lockfile ')).toEqual(['pnpm', 'install', '--frozen-lockfile'])
    expect(words(`sh -c 'git pull && pnpm build' "" --msg="it's \\"ok\\""`)).toEqual(['sh', '-c', 'git pull && pnpm build', '', `--msg=it's "ok"`])
    expect(words(String.raw`"C:\Program Files\tool.exe" C:\app`)).toEqual([String.raw`C:\Program Files\tool.exe`, String.raw`C:\app`])
  })

  it('refuses a quote that is never closed', () => {
    expect(words('sh -c "git pull')).toEqual({ error: 'a " is never closed' })
  })

  it('writes any words as a line that reads back the same', () => {
    const cases = [['pnpm', 'build'], ['sh', '-c', 'a b'], ['x', '', `it's`, 'say "hi"', String.raw`C:\a b\\`, String.raw`\"'`]]
    for (const list of cases)
      expect(words(joinStepLine(list))).toEqual(list)
    expect(joinStepLine(['pnpm', 'build'])).toBe('pnpm build')
  })
})
