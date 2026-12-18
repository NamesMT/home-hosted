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
export function unknownServerError(id: string, alsoIn?: readonly string[]): DetailedError {
  const message = alsoIn === undefined || alsoIn.length === 0 ? `unknown server "${id}"` : elsewhere(id, alsoIn)
  return new DetailedError(message, { statusCode: 404, code: 'UNKNOWN_SERVER' })
}

/**
 * An id this workspace does not declare may be another workspace's: naming them gives a caller that
 * forgot `?workspace=` (a model especially) a next step instead of a dead end.
 */
function elsewhere(id: string, workspaces: readonly string[]): string {
  if (workspaces.length === 1)
    return `unknown server "${id}" in this workspace — it is declared in workspace "${workspaces[0]}": pass that workspace`
  const named = workspaces.map(name => `"${name}"`).join(', ')
  return `unknown server "${id}" in this workspace — it is declared in workspaces ${named}: pass one of them as the workspace`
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
