import process from 'node:process'
import readline from 'node:readline'
import { Writable } from 'node:stream'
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
 * For a hint someone else, or an agent reading an MCP result, may have to run elsewhere.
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
  refusal(message)
  process.exit(1)
}

/**
 * The same red `error <message>` on stderr, for a refusal that still has work to do after it. Every
 * refusal goes to stderr: a `--json` caller parses stdout.
 */
export function refusal(message: string): void {
  process.stderr.write(`${paint('31', 'error')} ${message}\n`)
}

/** For a command that leaves temporary files behind when it is killed: `exit` handlers run only on a real exit. `before` runs first and must be synchronous. Answers how to stop. */
export function exitOnSignals(before?: () => void): () => void {
  const handlers = ([['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const).map(([signal, code]) => {
    const handler = (): never => {
      before?.()
      return process.exit(code)
    }
    process.once(signal, handler)
    return () => void process.removeListener(signal, handler)
  })
  return () => handlers.forEach(remove => remove())
}

/** A `--json` answer: one pretty-printed document on stdout. */
export function printJson(document: unknown): void {
  process.stdout.write(`${JSON.stringify(document, null, 2)}\n`)
}

export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** How long after a hidden line the rest of a paste may take to arrive. */
const PASTE_SETTLE_MS = 50

/**
 * One line from the terminal, or `null` when the input ends first (Ctrl-D, an exhausted pipe). Ctrl-C ends
 * the command: a raw-mode terminal hands it to readline, which would only close and let the command go on.
 */
function ask(question: string, output: NodeJS.WritableStream, hidden = false): Promise<string | null> {
  const input = process.stdin
  // An ended stream never says so again, so readline would wait for ever.
  if (input.readableEnded)
    return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    // Clearing what readline echoed comes too late for a pasted line, so nothing it writes is shown.
    const silent = new Writable({ write: (_chunk, _encoding, done) => done() })
    const rl = readline.createInterface(hidden ? { input, output: silent, terminal: true } : { input, output })
    let answer: string | null = null
    let settling: ReturnType<typeof setTimeout> | undefined
    let several = false
    const take = (line: string): void => {
      // A pasted key would lose all but its first line, and nothing on screen shows that.
      several ||= answer !== null && line.trim().length > 0
      answer ??= line
      if (!hidden)
        return rl.close()
      clearTimeout(settling)
      settling = setTimeout(() => {
        several ||= rl.line.trim().length > 0
        rl.close()
      }, PASTE_SETTLE_MS)
    }
    rl.once('close', () => {
      clearTimeout(settling)
      if (hidden || answer === null)
        output.write('\n')
      if (hidden && several)
        reject(new Error('more than one line'))
      resolve(answer)
    })
    rl.once('SIGINT', () => {
      rl.close()
      process.exit(130)
    })
    if (hidden)
      output.write(question)
    // A last line with no newline arrives as `line`, not through the question.
    rl.on('line', take)
    rl.question(question, take)
  })
}

async function needAnswer(question: string, output: NodeJS.WritableStream, hidden: boolean, severalLines = ''): Promise<string> {
  const answer = await ask(question, output, hidden).catch(() => {
    fail(severalLines)
  })
  if (answer === null)
    fail('no answer — the input ended first')
  return answer
}

export function prompt(question: string, output: NodeJS.WritableStream = process.stdout): Promise<string> {
  return needAnswer(question, output, false)
}

/**
 * Reads a line with echo suppressed, so the password never lands in scrollback. On stderr: stdout may be a file.
 */
export function promptHidden(question: string, instead = 'enter it as one line'): Promise<string> {
  return needAnswer(question, process.stderr, true, `that was more than one line, and this prompt takes one, so nothing was stored — ${instead}`)
}

/** A yes/no question that defaults to no; input that ends is a no. */
export async function agreed(question: string, output: NodeJS.WritableStream = process.stdout): Promise<boolean> {
  return /^y(?:es)?$/i.test((await ask(`${question} [y/N] `, output) ?? '').trim())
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
  return await agreed(question, process.stderr)
}

/** An empty answer takes the default; input that ends is a no, whatever the default. */
export async function confirm(question: string, fallback: boolean): Promise<boolean> {
  const answer = (await ask(`${question} ${fallback ? '[Y/n]' : '[y/N]'} `, process.stdout))?.trim().toLowerCase()
  if (answer === '')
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
