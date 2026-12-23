import type { ServerResponse } from 'node:http'
import { AsyncLocalStorage } from 'node:async_hooks'

/** The answer being written for the request this code runs in; absent in a test that calls the app directly. */
const answers = new AsyncLocalStorage<ServerResponse>()

/** How long a client may take to read an answer before the task goes ahead without it. */
const ANSWER_TIMEOUT_MS = 3_000

/** Runs a request's handler so that `afterResponse` can tell when its answer has gone out. */
export function whileAnswering<T>(response: ServerResponse | undefined, handle: () => T): T {
  return response === undefined ? handle() : answers.run(response, handle)
}

/**
 * Runs a task after the current response has been written — moving the control listener closes the
 * connection serving the request that asked for it, and an answer cut off reads as a failed request.
 */
export function afterResponse(task: () => Promise<void>, onError?: (error: unknown) => void): void {
  const run = (): void => {
    void task().catch((error: unknown) => {
      onError?.(error)
    })
  }
  const response = answers.getStore()
  if (response === undefined || response.closed) {
    setImmediate(run)
    return
  }
  let started = false
  let timer: NodeJS.Timeout | undefined
  const once = (): void => {
    if (started)
      return
    started = true
    clearTimeout(timer)
    run()
  }
  timer = setTimeout(once, ANSWER_TIMEOUT_MS)
  response.once('close', once)
}
