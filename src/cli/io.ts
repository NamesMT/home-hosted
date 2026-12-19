import process from 'node:process'
import readline from 'node:readline'
import { shellQuote } from '#src/helpers/shell'

/**
 * The bits every command shares: colours, the failure shape, readline. Imported before citty runs, so
 * it may not read the state directories or `helpers/paths.ts`.
 */

export const isTty = (): boolean => process.stdout.isTTY === true

export const paint = (code: string, text: string): string => (isTty() ? `\x1B[${code}m${text}\x1B[0m` : text)
export const dim = (text: string): string => paint('2', text)
export const bold = (text: string): string => paint('1', text)
export const cyan = (text: string): string => paint('36', text)
export const green = (text: string): string => paint('32', text)
export const heading = (text: string): string => paint('1;4', text)

/** The seam `ui-switch` takes, so the command stays testable without a terminal. */
export const style = { bold, dim, green }

/**
 * How this process was invoked, so a hint names a command the person can run (`npx` leaves no
 * `home-hosted` on PATH). Carries `--home` and `--project` whenever either was chosen, so a pasted
 * hint reaches the same state. `HHOSTED_INVOCATION` overrides the program, never the state.
 */
export function invocation(): string {
  const parts = [invocationProgram()]
  for (const [name, value] of [['--home', process.env.HHOSTED_HOME], ['--project', process.env.HHOSTED_PROJECT]] as const) {
    const chosen = value?.trim()
    if (chosen !== undefined && chosen.length > 0)
      parts.push(`${name} ${shellQuote(chosen)}`)
  }
  return parts.join(' ')
}

/**
 * The invocation, without the `--home` that only reaches a checkout (`pnpm exec tsx src/cli.ts --home`).
 * For a hint that another person — or an agent reading an MCP tool result — may have to run: a
 * developer-checkout command and its absolute state path are noise, and often unrunnable, for them.
 */
export function portableInvocation(): string {
  return invocationProgram()
}

function invocationProgram(): string {
  const override = process.env.HHOSTED_INVOCATION?.trim()
  if (override !== undefined && override.length > 0)
    return override

  const entry = process.argv[1] ?? ''
  // A package-manager cache means the package is not installed.
  if (/[\\/](?:_npx|dlx)[\\/]/.test(entry))
    return 'npx home-hosted'
  if (/[\\/]cli\.ts$/.test(entry))
    return 'pnpm exec tsx src/cli.ts'

  return 'home-hosted'
}

/**
 * A reader that hangs up (`status | head -1`) is a finished conversation: exit 0 rather than an
 * EPIPE stack trace. The code differs per platform (`EPIPE`, `ENOTCONN` on macOS,
 * `ERR_STREAM_DESTROYED`), so the test is whether the error says the reader went away. Other write
 * failures still end the process.
 */
const READER_GONE = /^(?:EPIPE|ENOTCONN|ERR_STREAM_DESTROYED|ERR_STREAM_WRITE_AFTER_END|ECONNRESET)$/

export function isClosedReaderError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (typeof code === 'string' && READER_GONE.test(code))
    return true
  const message = (error as Error | null)?.message ?? ''
  return /^(?:closed|write after end|premature close)$/i.test(message)
}

export function treatClosedReaderAsDone(): void {
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (isClosedReaderError(error))
      process.exit(0)
    throw error
  })
}

export function fail(message: string): never {
  process.stderr.write(`${paint('31', 'error')} ${message}\n`)
  process.exit(1)
}

/**
 * The same red `error <message>` on stderr, for a refusal that still has work to do after it. Every
 * refusal goes to stderr: a `--json` caller parses stdout.
 */
export function refusal(message: string): void {
  process.stderr.write(`${paint('31', 'error')} ${message}\n`)
}

/**
 * A `--json` answer: one pretty-printed document on stdout. Every command prints through this, so a
 * script sees one shape everywhere.
 */
export function printJson(document: unknown): void {
  process.stdout.write(`${JSON.stringify(document, null, 2)}\n`)
}

export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function prompt(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    rl.question(question, (answer) => {
      rl.close()
      resolve(answer)
    })
  })
}

/**
 * Whether a person agreed to a destructive step: `--yes` agrees outright; otherwise a terminal is
 * asked (default no), and with no terminal there is no one to ask, so the command is refused.
 */
export async function confirmed(question: string, yes: boolean): Promise<boolean> {
  if (yes)
    return true
  if (process.stdin.isTTY !== true)
    fail(`${question} — pass --yes to confirm it without a terminal`)
  // Asked on stderr: stdout is the command's answer, and `--json` must leave it one document.
  const answer = await new Promise<string>((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
    rl.question(`${question} [y/N] `, (line) => {
      rl.close()
      resolve(line)
    })
  })
  return /^y(?:es)?$/i.test(answer.trim())
}

/** Reads a line with echo suppressed, so the password never lands in scrollback. */
export function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    const onData = (): void => {
      readline.clearLine(process.stdout, 0)
      readline.cursorTo(process.stdout, 0)
      process.stdout.write(question)
    }

    process.stdin.on('data', onData)
    rl.question(question, (answer) => {
      process.stdin.off('data', onData)
      rl.close()
      process.stdout.write('\n')
      resolve(answer)
    })
  })
}

export async function confirm(question: string, fallback: boolean): Promise<boolean> {
  const answer = (await prompt(`${question} ${fallback ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase()
  if (answer.length === 0)
    return fallback
  return answer === 'y' || answer === 'yes'
}

/**
 * `recorded` while the first-run password is in use and its text is in the secrets file; `unrecorded`
 * when it is in use but the text is gone (a restore may carry only the hash); `null` otherwise.
 */
export type FirstRunPassword = { kind: 'recorded', account: string, password: string } | { kind: 'unrecorded', account: string }

export async function firstRunPasswordState(file?: string): Promise<FirstRunPassword | null> {
  const { SecretsStore } = await import('#src/config/secrets')
  const path = file ?? (await import('#src/helpers/paths')).globalSecretsPath
  try {
    const store = new SecretsStore(path, undefined, 'global')
    const account = store.listAccounts().find(entry => entry.isDefault)?.id
    if (account === undefined)
      return null
    const password = store.initialPassword
    return password === null ? { kind: 'unrecorded', account } : { kind: 'recorded', account, password }
  }
  catch {
    return null
  }
}

export function unrecordedFirstRunHint(): string {
  return `the first-run secret is in use but no longer recorded — run \`${invocation()} account reset\``
}

export async function firstRunPassword(): Promise<string | null> {
  const state = await firstRunPasswordState()
  return state?.kind === 'recorded' ? state.password : null
}
