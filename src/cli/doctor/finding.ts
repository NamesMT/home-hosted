/** What a check of `doctor` answers, and the one runner that keeps a broken check from taking the rest with it. */
import { reasonLine } from '#src/services/standing-alerts'
import { errorMessage } from '#src/shared/error-message'

export type CheckStatus = 'ok' | 'warning' | 'problem' | 'unchecked'

export interface Finding {
  /** `<group>.<check>`, stable for a script; one check may answer several findings. */
  id: string
  status: CheckStatus
  title: string
  detail?: string
  /** A command or an action that fixes it. */
  fix?: string
  workspace?: string
  server?: string
}

type Extra = Partial<Pick<Finding, 'detail' | 'fix' | 'workspace' | 'server'>>

const finding = (status: CheckStatus) => (id: string, title: string, extra: Extra = {}): Finding => ({ id, status, title, ...extra })

export const passed = finding('ok')
export const warning = finding('warning')
export const problem = finding('problem')
export const unchecked = finding('unchecked')

export interface Check {
  id: string
  /** What could not be checked, when `run` throws or does not finish. */
  title: string
  run: () => Finding[] | Promise<Finding[]>
}

/**
 * A stored error as it may be printed: a parse error quotes the file, and a schema error quotes the value,
 * and either can be a credential.
 */
export function safeText(text: string): string {
  return reasonLine(text
    .replace(/(Unexpected token [\s\S]{1,8}?), [\s\S]*is not valid JSON/g, '$1, not valid JSON')
    .replace(/\s*\(was [^\n]*\)/g, ''))
}

/** Every check at once, in the order given. */
export async function runChecks(checks: readonly Check[], timeoutMs: number): Promise<Finding[]> {
  const answers = await Promise.all(checks.map(async (check) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<Finding[]>((resolve) => {
      timer = setTimeout(() => resolve([unchecked(check.id, check.title, { detail: `no answer within ${timeoutMs / 1000} s` })]), timeoutMs)
    })
    try {
      return await Promise.race([Promise.resolve().then(check.run), late])
    }
    catch (error) {
      return [unchecked(check.id, check.title, { detail: safeText(errorMessage(error)) })]
    }
    finally {
      clearTimeout(timer)
    }
  }))
  return answers.flat()
}
