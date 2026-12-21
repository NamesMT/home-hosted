import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/**
 * Runs the CLI as `node --import=tsx`: the `.bin/tsx` shim is a shell script Windows cannot execute.
 * `cwd` is the repository root so `tsx` resolves from its `node_modules`.
 */
const root = fileURLToPath(new URL('../..', import.meta.url))
const cli = path.join(root, 'src', 'cli.ts')

export interface CliRun {
  status: number | null
  stdout: string
  stderr: string
  /** `stdout` then `stderr`, colour-free — a failure may put its reason on either one. */
  output: string
}

export interface CliRunOptions {
  /** Passed as `--home` and `HHOSTED_HOME`, so nothing reads the real state directory. */
  home?: string
  env?: Record<string, string | undefined>
  /** Bounds a hung child; a sync spawn cannot be interrupted by the test's own timeout. */
  timeout?: number
  /** Written to the child's stdin (`secret set … --stdin`). */
  input?: string
}

/** The executable and its arguments — exported so a test can pin what is spawned and how. */
export function cliArgv(args: string[], home?: string): [executable: string, ...argv: string[]] {
  return [
    process.execPath,
    '--import=tsx',
    cli,
    ...(home === undefined ? [] : ['--home', home]),
    ...args,
  ]
}

/**
 * The same run, awaited instead of blocked. Required whenever the child must talk to a stub panel
 * living in this process: `spawnSync` would freeze the event loop that answer depends on.
 */
export function runCliAsync(args: string[], options: CliRunOptions = {}): Promise<CliRun> {
  const [executable, ...argv] = cliArgv(args, options.home)
  return new Promise((resolve, reject) => {
    const child = spawn(executable, argv, {
      cwd: root,
      timeout: options.timeout,
      env: {
        ...process.env,
        ...(options.home === undefined ? {} : { HHOSTED_HOME: options.home }),
        ...options.env,
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.once('error', reject)
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      // A command may reject arguments before reading its input.
      if (error.code !== 'EPIPE')
        reject(error)
    })
    child.stdin.end(options.input)
    child.once('close', (status) => {
      const out = plain(stdout)
      const err = plain(stderr)
      resolve({ status, stdout: out, stderr: err, output: `${out}${err}` })
    })
  })
}

/** Runs `home-hosted <args>` and returns what it printed. A non-zero exit is data, not a throw. */
export function runCli(args: string[], options: CliRunOptions = {}): CliRun {
  const [executable, ...argv] = cliArgv(args, options.home)
  const result = spawnSync(executable, argv, {
    cwd: root,
    encoding: 'utf8',
    timeout: options.timeout ?? 120_000,
    ...(options.input === undefined ? {} : { input: options.input }),
    env: {
      ...process.env,
      ...(options.home === undefined ? {} : { HHOSTED_HOME: options.home }),
      ...options.env,
    },
  })
  const stdout = plain(result.stdout ?? '')
  const stderr = plain(result.stderr ?? '')
  return { status: result.status, stdout, stderr, output: `${stdout}${stderr}` }
}

function plain(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001B\[[0-9;]*m/g, '')
}
