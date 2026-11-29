import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'

/**
 * Validates a value that is not a request target (a URL parameter, a payload read by hand) into the
 * standard error envelope. Request bodies and queries go through `validate()` instead.
 */
export function parseOrThrow<T>(schema: (input: unknown) => unknown, input: unknown, label: string): T {
  const result = schema(input)
  if (result instanceof type.errors) {
    throw new DetailedError(`${label}: ${result.summary}`, {
      statusCode: 400,
      code: 'INVALID_INPUT',
      detail: result.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })),
    })
  }
  return result as T
}
