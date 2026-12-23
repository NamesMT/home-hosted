import { useFormBlocks } from '@ui-shared/useFormBlocks'
import { describe, expect, it } from 'vitest'
import { reactive } from 'vue'

function setup() {
  const live: { a: number | null, b: number | null } = { a: 1, b: 1 }
  const form = reactive({ a: 0, b: 0 })
  const fill = (key: 'a' | 'b') => (): boolean => {
    const value = live[key]
    if (value === null)
      return false
    form[key] = value
    return true
  }
  return { live, form, blocks: useFormBlocks<'a' | 'b'>({ a: fill('a'), b: fill('b') }, key => ({ value: form[key] })) }
}

describe('useFormBlocks', () => {
  it('keeps the block being edited and refills the others', () => {
    const { live, form, blocks } = setup()
    blocks.syncFromLive()
    form.a = 50
    Object.assign(live, { a: 2, b: 2 })
    blocks.syncFromLive()
    expect(form).toEqual({ a: 50, b: 2 })
  })

  it('fills a block whose defaults differ from live state, because nobody edited it', () => {
    const { live, form, blocks } = setup()
    live.a = null
    blocks.syncFromLive()
    expect(blocks.snapshots).not.toHaveProperty('a')
    live.a = 7
    blocks.syncFromLive()
    expect(form.a).toBe(7)
  })

  it('resets one block without touching an edit in another', () => {
    const { form, blocks } = setup()
    blocks.syncFromLive()
    Object.assign(form, { a: 50, b: 60 })
    blocks.refill('a')
    blocks.syncFromLive()
    expect(form).toEqual({ a: 1, b: 60 })
  })

  it('follows live state again once told to forget', () => {
    const { form, blocks } = setup()
    blocks.syncFromLive()
    form.a = 50
    blocks.forget()
    blocks.syncFromLive()
    expect(form.a).toBe(1)
  })
})
