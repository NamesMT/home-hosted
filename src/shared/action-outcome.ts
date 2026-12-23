import { errorMessage } from './error-message'

/** One action's own result: a form reads the call it made, never a shared "last error". */
export type Outcome<T> = { ok: true, value: T } | { ok: false, error: string }

export interface ActionRun<T> {
  outcome: Outcome<T>
  /** What the action threw, so the caller can tell a lapsed session from a refusal. */
  actionError?: unknown
  /** The re-read of state after a successful action failed; the action itself still succeeded. */
  refetchError?: unknown
}

/**
 * Runs an action, then re-reads state — and reports the two separately, so a failed refetch never
 * reports a save that is already on disk as failed.
 */
export async function runThenRefetch<T>(action: () => Promise<T>, refetch: () => Promise<unknown>): Promise<ActionRun<T>> {
  let value: T
  try {
    value = await action()
  }
  catch (error) {
    return { outcome: { ok: false, error: errorMessage(error) }, actionError: error }
  }
  // The panel is about to be away; whoever follows the move reads the state once it is back.
  if ((value as { rebinding?: unknown } | null | undefined)?.rebinding === true)
    return { outcome: { ok: true, value } }
  try {
    await refetch()
  }
  catch (error) {
    return { outcome: { ok: true, value }, refetchError: error }
  }
  return { outcome: { ok: true, value } }
}
