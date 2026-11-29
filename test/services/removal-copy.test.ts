import { describe, expect, it } from 'vitest'
import { stockCopy } from '../helpers/stock-copy'

describe('the removal confirmation', () => {
  it('names both losses and never promises the logs survive', () => {
    const copies: Array<[string, string]> = [
      ['ServerCard', stockCopy('serverCard.removeDescription', { label: 'web' })],
      ['ServerDetailView', stockCopy('views.serverDetail.removeDescription', { label: 'web' })],
    ]
    for (const [name, copy] of copies) {
      expect(copy, `${name}: the logs do not stay on disk any more`).not.toContain('persisted logs stay on disk')
      expect(copy, `${name}: the history goes with them`).toContain('crash history are deleted')
    }
  })
})
