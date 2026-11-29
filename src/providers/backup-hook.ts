import type { Buffer } from 'node:buffer'
import type { ChildProcess } from 'node:child_process'
import type { BackupHookConfig, ServerConfig } from '#src/shared/contracts'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { ensureStateDir } from '#src/helpers/paths'
import { resolveRecord, resolveTemplates } from '#src/helpers/template'
import { resolveCwd } from '#src/providers/process'
import { serverTemplateVars } from '#src/providers/server-vars'

/**
 * Runs one backup hook (`dump` before capture, `load` after restore): one program plus args, never a
 * shell string. Unlike `bootstrap` it is not best-effort — a failed `dump` must refuse the backup.
 */

export interface HookResult {
  ok: boolean
  code: number | null
  /** Bounded tail of both streams, for the plan and the error. */
  output: string
  /** Set when the process could not be started or timed out. */
  error?: string
}

const OUTPUT_TAIL_BYTES = 8 * 1024

function tail(previous: string, chunk: string): string {
  const next = previous + chunk
  return next.length <= OUTPUT_TAIL_BYTES ? next : next.slice(next.length - OUTPUT_TAIL_BYTES)
}

/** Run a hook for one entry. `dumpDir` is passed in so `dump` and `load` get the same absolute path. */
export async function runBackupHook(
  hook: BackupHookConfig,
  server: ServerConfig,
  dumpDir: string,
  options: { requireDumpDir?: boolean } = {},
): Promise<HookResult> {
  const vars = { ...serverTemplateVars(server), dumpDir }
  const cwd = resolveCwd(server.cwd)
  const args = resolveTemplates(hook.args, vars)

  // A hook naming `{dumpDir}` gets a directory that exists, or the tool fails with a worse message.
  if (options.requireDumpDir !== false)
    ensureStateDir(dumpDir)

  let child: ChildProcess
  try {
    child = spawn(hook.command, args, {
      cwd,
      env: { ...process.env, ...resolveRecord(hook.env, vars) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
  }
  catch (error) {
    return { ok: false, code: null, output: '', error: `could not start: ${(error as Error).message}` }
  }

  let output = ''
  child.stdout?.on('data', (chunk: Buffer) => {
    output = tail(output, chunk.toString())
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    output = tail(output, chunk.toString())
  })

  const outcome = await new Promise<{ code: number | null, error?: string }>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      }
      catch {
      }
      resolve({ code: null, error: `timed out after ${hook.timeoutMs}ms` })
    }, hook.timeoutMs)
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolve({ code })
    })
    child.once('error', (error) => {
      clearTimeout(timer)
      // The same sentence as the `catch` above: `ENOENT` for a missing binary arrives on this event.
      resolve({ code: null, error: `could not start: ${error.message}` })
    })
  })

  return {
    ok: outcome.error === undefined && outcome.code === 0,
    code: outcome.code,
    output,
    ...(outcome.error === undefined ? {} : { error: outcome.error }),
  }
}

/** The line a person reads when a hook fails: the entry, the program and its last output. */
export function hookFailure(action: 'dump' | 'load', server: ServerConfig, result: HookResult): string {
  const detail = result.error ?? (result.code === null ? 'no exit code' : `exit ${result.code}`)
  const said = result.output.trim().split('\n').filter(line => line.trim().length > 0).slice(-3).join(' / ')
  return `the ${action} hook for "${server.id}" failed (${detail})${said.length === 0 ? '' : `: ${said}`}`
}
