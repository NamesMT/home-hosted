/** The panel process itself, as `status` reads it, and the one read of its state the other checks share. */
import type { Finding } from '#src/cli/doctor/finding'
import type { StateWorkspace } from '#src/cli/panel-state'
import type { ConfiguredListener } from '#src/helpers/daemon'
import type { Runtime } from '#src/helpers/runtime-record'
import type { ProcessLiveness } from '#src/providers/port'
import type { BackupsView, ProxyView } from '#src/shared/contracts'
import fs from 'node:fs'
import { passed, problem, warning } from '#src/cli/doctor/finding'
import { invocation } from '#src/cli/io'
import { STATE_PATH, stateFrom } from '#src/cli/panel-state'
import { configuredPanelAddress, isLiveLiveness, probeRuntime, readRuntime, requestControl, runtimeLiveness } from '#src/helpers/daemon'
import { readLastStop } from '#src/helpers/last-stop'
import { isRecord } from '#src/shared/shape'

/** The parts of `GET /api/state` the checks read; an older panel may leave any of them out. */
export interface PanelFrame {
  workspaces: StateWorkspace[]
  settingsError: string | null
  backups?: BackupsView
  proxy?: ProxyView
}

export interface PanelFacts {
  runtime: Runtime | null
  liveness: ProcessLiveness | null
  /** The recorded process is alive and is this panel. */
  running: boolean
  reachable: boolean
  /** What holds the configured port while no live record says a panel should. */
  listener: ConfiguredListener | null
  lastStopAt: number | null
  initialised: boolean
  frame: PanelFrame | null
}

export async function readPanel(workspacesPath: string): Promise<PanelFacts> {
  const runtime = readRuntime()
  const liveness = runtime === null ? null : await runtimeLiveness(runtime)
  const running = liveness !== null && isLiveLiveness(liveness)
  const reachable = running && (await probeRuntime(runtime!, 2000)).reachable
  return {
    runtime,
    liveness,
    running,
    reachable,
    // http then https must fit the check's limit (a stalled TLS handshake takes twice the timeout), or a silent
    // stranger on the port reads as "could not check".
    listener: running ? null : await configuredPanelAddress(1000),
    lastStopAt: running ? null : readLastStop()?.at ?? null,
    initialised: fs.existsSync(workspacesPath),
    frame: reachable ? await readFrame(runtime!) : null,
  }
}

async function readFrame(runtime: Runtime): Promise<PanelFrame | null> {
  const answer = await requestControl(runtime, STATE_PATH, 2500, 'GET')
  const workspaces = stateFrom(answer)
  if (workspaces === null || !isRecord(answer!.body))
    return null
  const body = answer!.body as { settingsError?: { message?: unknown } | null, backups?: BackupsView, proxy?: ProxyView }
  const message = body.settingsError?.message
  return {
    workspaces,
    settingsError: typeof message === 'string' ? message : null,
    ...(isRecord(body.backups) ? { backups: body.backups } : {}),
    ...(isRecord(body.proxy) ? { proxy: body.proxy } : {}),
  }
}

export function panelFindings(panel: PanelFacts, cliVersion: string): Finding[] {
  const { runtime, listener } = panel
  if (panel.running && runtime !== null) {
    const answering = panel.reachable
      ? passed('panel.running', `the panel is running on ${runtime.url}`)
      : problem('panel.running', 'the panel process is alive but does not answer', { detail: `pid ${runtime.pid}, ${runtime.url}; its console is in ${runtime.logFile}`, fix: `${invocation()} restart` })
    const version = runtime.version === cliVersion
      ? passed('panel.version', `the panel and this CLI are both ${cliVersion}`)
      : warning('panel.version', 'the running panel is another version than this CLI', { detail: `panel ${runtime.version}, CLI ${cliVersion}`, fix: `${invocation()} restart, run from the install you mean to use` })
    return [answering, version]
  }

  const findings: Finding[] = []
  if (listener?.kind === 'panel') {
    findings.push(problem('panel.running', 'a panel of this home answers, but no run.json names its process', {
      detail: listener.url,
      fix: `stop that process yourself (\`${invocation()} ls --port ${new URL(listener.url).port}\` names its pid), then \`${invocation()} up\``,
    }))
    return findings
  }
  if (runtime !== null) {
    findings.push(problem('panel.running', 'the panel died: run.json is stale', {
      detail: panel.liveness === 'recycled' ? `pid ${runtime.pid} now belongs to another process` : `pid ${runtime.pid} is gone`,
      fix: `${invocation()} up (why it stopped: ${runtime.logFile})`,
    }))
  }
  else if (panel.lastStopAt !== null) {
    findings.push(warning('panel.running', 'the panel is stopped (someone ran `down`)', { fix: `${invocation()} up` }))
  }
  else if (panel.initialised) {
    findings.push(problem('panel.running', 'the panel is not running', { fix: `${invocation()} up` }))
  }
  else {
    findings.push(warning('panel.running', 'the panel is not running, and has not run in this home', { fix: `${invocation()} up` }))
  }
  if (listener?.kind === 'other') {
    findings.push(problem('panel.port', `the panel's port ${listener.port} is held by something else`, {
      fix: `\`${invocation()} ls --port ${listener.port}\` names it; free the port, or \`${invocation()} up --port <other port>\``,
    }))
  }
  return findings
}
