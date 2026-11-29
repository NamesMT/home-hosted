import { DetailedError } from '@namesmt/utils'

export const UNKNOWN_SERVER: unique symbol = Symbol('hh.unknownServer')

/** Why a lifecycle action was refused, as a kind; it selects the wire code. `unknown` becomes `ACTION_FAILED`. */
export type ActionReason = 'disabled' | 'busy' | 'port-in-use' | 'dependency-failed'
  /** A stop that left something running: a pid that outlived SIGKILL, or a compose stack's containers. */
  | 'survivor' | 'lingering-stack'

export interface ActionOutcome {
  ok: boolean
  error?: string
  /** A stop that succeeded: the entries still running that declare `dependsOn` this one. */
  dependents?: string[]
  /** Internal: picks the wire `code`, never sent to a client. */
  reason?: ActionReason
  /**
   * Set when the failure was "no such entry" rather than "this entry cannot act". A symbol, so it
   * never joins the JSON a client receives; `missingServer()` is the only writer.
   */
  [UNKNOWN_SERVER]?: true
}

export function missingServer(id: string): ActionOutcome {
  return { ok: false, error: `unknown server "${id}"`, [UNKNOWN_SERVER]: true }
}

/** The route-side, throwing form of `missingServer()`: one owner for the message, 404 and code. */
export function unknownServerError(id: string): DetailedError {
  return new DetailedError(`unknown server "${id}"`, { statusCode: 404, code: 'UNKNOWN_SERVER' })
}

/**
 * The stable code for a failed action, naming which refusal it was. `code` sits beside `ok`/`error`
 * because older UIs read those.
 */
export function actionCode(result: ActionOutcome): string {
  if (result[UNKNOWN_SERVER] === true)
    return 'UNKNOWN_SERVER'
  switch (result.reason) {
    case 'disabled': return 'SERVER_DISABLED'
    case 'busy': return 'SERVER_BUSY'
    case 'port-in-use': return 'PORT_IN_USE'
    case 'dependency-failed': return 'DEPENDENCY_FAILED'
    default: return 'ACTION_FAILED'
  }
}

export function actionAnswer(result: ActionOutcome): ActionOutcome & { code?: string, message?: string } {
  // `ok`/`error` stay for older clients; `reason` is stripped — it selected the code.
  if (result.ok)
    return { ...result }
  const { reason: _reason, ...rest } = result
  return { ...rest, message: result.error ?? 'the action failed', code: actionCode(result) }
}

export function statusForAction(result: ActionOutcome): 200 | 404 | 409 {
  if (result.ok)
    return 200
  return result[UNKNOWN_SERVER] === true ? 404 : 409
}
