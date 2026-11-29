import { type } from 'arktype'
import { invalidInput } from '#src/helpers/validator'

/**
 * Validates a value that is not a request target (a URL parameter, a payload read by hand) into the
 * standard error envelope. Request bodies and queries go through `validate()` instead.
 */
export function parseOrThrow<T>(schema: (input: unknown) => unknown, input: unknown, label: string): T {
  const result = schema(input)
  if (result instanceof type.errors) {
    throw invalidInput(`${label}: ${result.summary}`, result.issues as never)
  }
  return result as T
}
