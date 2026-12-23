import { isBlockEdited } from '@shared/patch-diff'
import { shallowReactive } from 'vue'

/**
 * A settings form that follows live state block by block: a block the person is editing is left
 * alone, every other one is refilled.
 *
 * `fillers` copy a block out of live state and answer false while there is none. `snapshotOf` must
 * cover every field its filler writes, or an edit to the missing one is overwritten.
 */
export function useFormBlocks<Block extends string>(
  fillers: Record<Block, () => boolean>,
  snapshotOf: (block: Block) => unknown,
  // Reactive, because the pending patch is decided against it. Pass one to keep other blocks in it.
  snapshots: Partial<Record<Block, unknown>> = shallowReactive<Partial<Record<Block, unknown>>>({}),
) {
  const blocks = Object.keys(fillers) as Block[]

  /** Fills these blocks (all by default) even over an edit: after a save, and for a reset. */
  function refill(...only: Block[]): void {
    for (const block of only.length > 0 ? only : blocks) {
      if (fillers[block]())
        snapshots[block] = snapshotOf(block)
    }
  }

  function syncFromLive(): void {
    for (const block of blocks) {
      if (!isBlockEdited(snapshots[block], snapshotOf(block)))
        refill(block)
    }
  }

  /** Nothing counts as edited any more, so the next sync refills every block. */
  function forget(): void {
    for (const key of Object.keys(snapshots) as Block[])
      delete snapshots[key]
  }

  return { snapshots, refill, syncFromLive, forget }
}
