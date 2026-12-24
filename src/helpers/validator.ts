import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { ValidationTargets } from 'hono'
import { DetailedError } from '@namesmt/utils'
import { validator as standardValidator } from 'hono-openapi'

/**
 * ArkType-backed request validation: Hono stores the *parsed* value, so `c.req.valid('json')` is
 * typed and normalised; a failure becomes a `DetailedError`.
 */
export function validate<Target extends keyof ValidationTargets, Schema extends StandardSchemaV1>(target: Target, schema: Schema) {
  return standardValidator(target, schema, (result) => {
    if (result.success === false)
      throw invalidInput('validation failed', result.error)
  })
}

/**
 * The one `400 INVALID_INPUT` for input that did not validate — a request target here, a value read by
 * hand in `parseOrThrow` — so both answer the same `detail` shape.
 */
export function invalidInput(message: string, issues: StandardSchemaV1.FailureResult['issues']): DetailedError {
  return new DetailedError(message, { statusCode: 400, code: 'INVALID_INPUT', detail: normalizeIssues(issues) })
}

/** ArkType issues serialize poorly, so only the fields a client can act on survive. */
function normalizeIssues(error: StandardSchemaV1.FailureResult['issues']): Array<{ path: string, message: string }> {
  return error.map((issue) => {
    const path = (issue.path ?? [])
      .map(segment => (typeof segment === 'object' && segment !== null && 'key' in segment ? String(segment.key) : String(segment)))
      .join('.')
    // The message alone does not say which field, and many clients show only that.
    return { path, message: path === '' ? issue.message : `${path} ${issue.message}` }
  })
}
