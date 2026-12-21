import type { ChildProcess } from 'node:child_process'
import type { LogStream, NannyExit, NannySpec, NannyState } from '#src/shared/contracts'
import process from 'node:process'
import { NANNY_PROOF_ENV, serveNannyProof } from '#src/providers/nanny-proof'
import { describeNannyExit, describeSpawnError, NANNY_HEARTBEAT_MS, NANNY_TRAPPED_SIGNALS, nannyLogFile, writeNannyState } from '#src/providers/nanny-runtime'
import { spawnManaged, terminate } from '#src/providers/process'
import { LineSplitter } from '#src/services/log-buffer'
import { LogFiles } from '#src/services/log-files'

/** How long the nanny waits, after its child exits, for the pipes to hand over what they still hold. */
const NANNY_DRAIN_MS = 500

/** Signals this nanny's own process group; false where there is none to signal (Windows, not a leader). */
function signalOwnGroup(signal: NodeJS.Signals): boolean {
  if (process.platform === 'win32')
    return false
  try {
    process.kill(-process.pid, signal)
    return true
  }
  catch {
    return false
  }
}

/**
 * The nanny of one persistent entry: it spawns the child, owns its pipes (so a panel stop or SIGKILL
 * cannot break them), writes its log and leaves the exit in the state file. It never restarts
 * anything: retries, backoff and health stay the panel's business.
 */
export async function runNanny(spec: NannySpec, statePath: string): Promise<void> {
  const id = spec.serverId
  const startedAt = Date.now()
  const logFile = nannyLogFile(spec.logDir, id)
  // The file is the log's transport, not its retention policy, so it is always written.
  const logFiles = new LogFiles(spec.logDir, () => ({ ...spec.logs, persist: true }))

  let childPid: number | null = null
  let lastExit: NannyExit | null = null
  let exitCode = 0

  const identity = () => ({ serverId: id, nannyPid: process.pid, childPid, startedAt, logFile })
  const useProof = process.env[NANNY_PROOF_ENV] === '1'
  delete process.env[NANNY_PROOF_ENV]
  // Bind before spawning. Failure leaves no unsupervised child.
  const listener = useProof ? await serveNannyProof(identity, statePath) : null

  const persistState = (): void => {
    const state: NannyState = {
      ...identity(),
      ...(listener === null ? {} : { proof: listener.proof }),
      heartbeatAt: Date.now(),
    }
    if (lastExit !== null)
      state.lastExit = lastExit
    writeNannyState(statePath, state)
  }

  const emit = (stream: LogStream, text: string): void => {
    logFiles.append(id, { ts: Date.now(), stream, text })
  }

  // Traps go up before the child exists: a stop in between would orphan an unrecorded child.
  let stopping = false
  let pending: NodeJS.Signals | null = null
  let spawned: ChildProcess | null = null

  const stopChild = (child: ChildProcess, signal: NodeJS.Signals): void => {
    emit('system', `${signal} — stopping this entry (grace ${spec.stop.graceMs}ms)`)
    // The panel signals this pid alone, so `killGroup` is honoured here with one signal to our group.
    // The escalation stays on the child's pid — the group holds us too.
    if (spec.stop.killGroup && NANNY_TRAPPED_SIGNALS.has(spec.stop.signal) && signalOwnGroup(spec.stop.signal)) {
      const escalate = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        }
        catch {
          // already gone
        }
      }, spec.stop.graceMs)
      escalate.unref()
      child.once('exit', () => clearTimeout(escalate))
      return
    }
    void terminate(child, { signal: spec.stop.signal, killGroup: false, graceMs: spec.stop.graceMs })
  }

  const onSignal = (signal: NodeJS.Signals): void => {
    if (stopping)
      return
    stopping = true
    if (spawned === null)
      pending = signal
    else
      stopChild(spawned, signal)
  }

  for (const signal of NANNY_TRAPPED_SIGNALS)
    process.on(signal, () => onSignal(signal))

  // Not detached: the child shares the group the panel signals.
  const child = spawnManaged(
    { command: spec.command, args: spec.args, cwd: spec.cwd, env: spec.env },
    { detached: false },
  )
  spawned = child
  childPid = child.pid ?? null
  persistState()
  emit('system', `persistent: nanny pid ${process.pid} runs this entry`)
  if (pending !== null)
    stopChild(child, pending)

  const stdout = new LineSplitter((stream, text) => emit(stream, text))
  const stderr = new LineSplitter((stream, text) => emit(stream, text))
  child.stdout?.on('data', chunk => stdout.push('stdout', chunk))
  child.stderr?.on('data', chunk => stderr.push('stderr', chunk))
  // 'exit' can fire while the pipes still hold output (a crash's stack trace).
  const drained = Promise.all([child.stdout, child.stderr].map(stream => new Promise<void>((resolve) => {
    if (stream === null || stream.readableEnded || stream.destroyed)
      return resolve()
    stream.once('end', resolve)
    stream.once('close', resolve)
    stream.once('error', () => resolve())
  })))

  const heartbeat = listener === null ? setInterval(persistState, NANNY_HEARTBEAT_MS) : null
  heartbeat?.unref()

  await new Promise<void>((resolve) => {
    let settled = false
    const finish = (code: number | null, signal: NodeJS.Signals | null, runtimeMs: number, note?: string): void => {
      if (settled)
        return
      settled = true
      if (heartbeat !== null)
        clearInterval(heartbeat)
      listener?.close()
      stdout.flush('stdout')
      stderr.flush('stderr')
      lastExit = { code, signal, at: Date.now(), runtimeMs }
      emit('system', note ?? `persistent: exited with ${describeNannyExit(lastExit)}`)
      persistState()
      logFiles.dispose()
      // The panel reads the real cause from the state file; this is only the mirror.
      exitCode = code ?? (signal === null ? 0 : 1)
      resolve()
    }

    child.once('exit', (code, signal) => {
      const runtimeMs = Date.now() - startedAt
      // Capped: a successor that inherited the pipes keeps them open for as long as it runs.
      const cap = new Promise(resolve => setTimeout(resolve, NANNY_DRAIN_MS))
      void Promise.race([drained, cap]).then(() => finish(code, signal, runtimeMs))
    })
    child.once('error', (error: Error) => {
      finish(null, null, 0, `persistent: could not start the entry: ${describeSpawnError(error as NodeJS.ErrnoException, spec.command, spec.cwd)}`)
    })
  })

  // Exit explicitly: an inherited pipe held by a successor would otherwise keep this nanny alive,
  // reporting a healthy entry the panel can neither stop nor read.
  process.exit(exitCode)
}
