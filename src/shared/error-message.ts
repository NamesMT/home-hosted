/** One rendering for a thrown value, so a caught error reads the same everywhere. */
export function errorMessage(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}
