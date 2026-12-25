import type { DeployFailure } from './contracts'
import { type } from 'arktype'
import { deployFailureSchema } from './contracts'

/** What a deploy's refusal says about the step that failed; `null` for any other refusal, or an older panel's. */
export function deployFailureOf(detail: unknown): DeployFailure | null {
  const failure = deployFailureSchema(detail)
  return failure instanceof type.errors ? null : failure
}
