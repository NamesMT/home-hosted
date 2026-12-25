/**
 * The running panel's `/api`, from the CLI, through `/_hh/api` (run.json token, loopback). A command
 * that changes what an API route changes calls that route, so its rules are the route's own.
 */
import type { Subject } from '#src/cli/server-ref'
import type { ControlAnswer, ControlMethod } from '#src/helpers/daemon'
import { fail, invocation } from '#src/cli/io'

export interface PanelAnswer {
  status: number
  body: Record<string, unknown>
}

interface ControlOptions {
  query?: Record<string, string | undefined>
  body?: unknown
  timeoutMs?: number
}

/**
 * Resolve the live panel for each call, including after a restart during log --follow.
 * A missing panel permits an offline fallback. An unanswered request might have run and must never be retried.
 */
export async function liveControl(method: ControlMethod, path: string, options: ControlOptions): Promise<{ runtime: { url: string, version: string }, answer: ControlAnswer } | null> {
  const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
  const runtime = readRuntime()
  if (runtime === null || !await runtimeIsAlive(runtime))
    return null
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value.length > 0)
      params.set(key, value)
  }
  const search = params.size === 0 ? '' : `?${params.toString()}`
  const answer = await requestControl(runtime, `${path}${search}`, options.timeoutMs ?? 15_000, method, options.body)
  if (answer === null)
    fail(`the control panel is not answering on ${runtime.probeUrl}`)
  return { runtime: { url: runtime.url, version: runtime.version }, answer }
}

/** The live panel's answer, or `null` when no panel is running (the caller decides what that means). */
export async function panelApi(method: ControlMethod, path: string, options: ControlOptions = {}): Promise<PanelAnswer | null> {
  const live = await liveControl(method, `/_hh${path}`, { ...options, timeoutMs: options.timeoutMs ?? 150_000 })
  if (live === null)
    return null
  const { runtime, answer } = live
  const body = (answer.body ?? {}) as Record<string, unknown>
  // A panel from before `/_hh/api` has no route for the channel itself; a current one forwarding to a
  // missing `/api` route names that route instead.
  if (answer.status === 404 && body.code === 'NOT_FOUND' && String(body.message ?? '').includes(' /_hh/api/'))
    fail(`the panel on ${runtime.url} is home-hosted ${runtime.version}, which predates this command — \`${invocation()} restart\` it on this release`)
  // A panel from before 0.13 answers an unknown GET with its HTML shell: no JSON body at all.
  if (answer.status < 300 && (answer.body === null || typeof answer.body !== 'object'))
    fail(`the panel on ${runtime.url} is home-hosted ${runtime.version}, which predates this command — \`${invocation()} restart\` it on this release`)
  return { status: answer.status, body }
}

/** Fail with the panel's own sentence for a refusal; return the body otherwise. */
export function answered(answer: PanelAnswer): Record<string, unknown> {
  if (answer.status >= 300)
    fail(typeof answer.body.message === 'string' ? answer.body.message : typeof answer.body.error === 'string' ? answer.body.error : `the panel answered ${answer.status}`)
  return answer.body
}

/** As `answered`, for one server or job: an unknown id names the workspace that does declare it. */
export async function answeredAbout(answer: PanelAnswer, subject: Subject): Promise<Record<string, unknown>> {
  if (answer.body.code === 'UNKNOWN_SERVER' || answer.body.code === 'UNKNOWN_JOB') {
    const { unknownRefusal } = await import('#src/cli/server-ref')
    fail(await unknownRefusal(String(answer.body.message), subject))
  }
  return answered(answer)
}

/** The live panel, required: refuse with how to start it. */
export async function requirePanelApi(method: ControlMethod, path: string, options: { query?: Record<string, string | undefined>, body?: unknown, timeoutMs?: number, why: string, about?: Subject }): Promise<Record<string, unknown>> {
  const answer = await panelApi(method, path, options)
  if (answer === null)
    fail(`home-hosted is not running — ${options.why}, so start it with \`${invocation()} up\``)
  return options.about === undefined ? answered(answer) : await answeredAbout(answer, options.about)
}
