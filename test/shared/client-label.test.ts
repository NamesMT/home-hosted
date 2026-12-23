import { describe, expect, it } from 'vitest'
import { clientLabel, clientLabelFromEnv } from '#src/shared/client-label'

describe('the label a caller gives itself', () => {
  it('keeps a short plain name and refuses everything else', () => {
    expect(clientLabel('Claude Code')).toBe('claude-code')
    expect(clientLabel(' dsh ')).toBe('dsh')
    for (const bad of [undefined, '', 'a\nb', '<b>', '../x', 'x'.repeat(40), `hh_${'A'.repeat(20)}`, 7])
      expect(clientLabel(bad), String(bad)).toBeUndefined()
  })

  it('reads the environment: our own variable first, then what agents set', () => {
    expect(clientLabelFromEnv({})).toBeUndefined()
    expect(clientLabelFromEnv({ AI_AGENT: 'claude-code_2-1-357_agent' })).toBe('claude-code')
    expect(clientLabelFromEnv({ CLAUDECODE: '1' })).toBe('claude-code')
    expect(clientLabelFromEnv({ HHOSTED_CLIENT: 'cron', AI_AGENT: 'x' })).toBe('cron')
  })
})
