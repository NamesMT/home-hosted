/**
 * Runs a task after the current response has been written — moving the control listener closes the
 * connection serving the request that asked for it.
 */
export function afterResponse(task: () => Promise<void>, onError?: (error: unknown) => void): void {
  setImmediate(() => {
    void task().catch((error: unknown) => {
      onError?.(error)
    })
  })
}
