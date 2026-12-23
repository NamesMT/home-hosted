import { useSecretValues } from '@ui-shared/useSecretValues'
import { describe, expect, it, vi } from 'vitest'
import { nextTick, reactive } from 'vue'

function setup(write = vi.fn(async (_body: unknown): Promise<unknown> => ({}))) {
  const names = reactive({ declared: ['A', 'B'], saved: ['A'], blocked: false })
  const changed = vi.fn()
  const values = useSecretValues({
    declared: () => names.declared,
    savedDeclared: () => names.saved,
    setNames: () => [],
    blocked: () => names.blocked,
    write,
    changed,
  })
  return { names, changed, values, write }
}

describe('useSecretValues', () => {
  it('writes one value and blanks its box, but never a blank, unsaved or blocked one', async () => {
    const { names, changed, values, write } = setup()
    await values.save('A')
    values.drafts.B = 'b'
    await values.save('B')
    values.drafts.A = 'a'
    names.blocked = true
    await values.save('A')
    expect(write).not.toHaveBeenCalled()

    names.blocked = false
    await values.save('A')
    expect(write.mock.calls).toEqual([[{ set: { A: 'a' } }]])
    expect(values.drafts.A).toBe('')
    expect(values.done.value).toEqual({ action: 'saved', name: 'A' })
    expect(changed).toHaveBeenCalledOnce()
  })

  it('keeps what was typed when the panel refuses it', async () => {
    const { values, changed } = setup(vi.fn(async () => { throw new Error('refused') }))
    values.drafts.A = 'a'
    await values.save('A')
    expect(values.drafts.A).toBe('a')
    expect(values.error.value).toBe('refused')
    expect(changed).not.toHaveBeenCalled()
  })

  it('stores moved values once, and keeps them for a retry after a refusal', async () => {
    const write = vi.fn(async (_body: unknown): Promise<unknown> => ({})).mockRejectedValueOnce(new Error('refused'))
    const { values } = setup(write)
    values.take('B', 'moved')
    expect(await values.storeMoved()).toBe(false)
    expect(await values.storeMoved()).toBe(true)
    expect(write).toHaveBeenLastCalledWith({ set: { B: 'moved' } })
    expect(await values.storeMoved()).toBe(true)
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('drops the box of a name that is no longer declared', async () => {
    const { names, values } = setup()
    values.drafts.B = 'b'
    names.declared = ['A']
    await nextTick()
    expect(Object.keys(values.drafts)).toEqual(['A'])
  })
})
