<script setup lang="ts">
import type { Bind, DeployFailure, LogLine, ServerView } from '@shared/contracts'
import type { Outcome } from '@/composables/useControlPlane'
import { parseBind } from '@shared/contracts'
import { cpuBand } from '@shared/cpu-scale'
import { crashExcerpt } from '@shared/crash-cause'
import { deployFailureOf } from '@shared/deploy-failure'
import { portReading } from '@shared/port-reading'
import { probeBand } from '@shared/probe-latency'
import { isAsleep } from '@shared/server-form'
import { serverKey } from '@shared/server-key'
import { liveProcessParts, liveReadings } from '@shared/server-readings'
import { browserServerUrl, pageHostname } from '@shared/server-url'
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ConfirmButton from '@/components/ConfirmButton.vue'
import HealthChip from '@/components/HealthChip.vue'
import HistoryList from '@/components/HistoryList.vue'
import LogPane from '@/components/LogPane.vue'
import Sparkline from '@/components/Sparkline.vue'
import StatusChip from '@/components/StatusChip.vue'
import UsageHistory from '@/components/UsageHistory.vue'
import { unwatchLogs, useControlPlane, watchLogs } from '@/composables/useControlPlane'
import { flash, useUi } from '@/composables/useUi'
import { RequestError } from '@/lib/api'
import {
  briefBytes,
  formatAgo,
  formatDateTime,
  formatDuration,
  formatMs,
  formatRatio,
  formatUptime,
  relativeFrom,
} from '@/lib/format'
import { CPU_STROKE, CPU_VALUE_CLASS, ledClass, PROBE_STROKE, PROBE_VALUE_CLASS } from '@/lib/tones'
import { workspacePath } from '@/router'

const props = defineProps<{ server: ServerView, workspaceId: string, now: number }>()

const control = useControlPlane()
const router = useRouter()
const { drawerOpen } = useUi()

const config = computed(() => props.server.config)
const label = computed(() => (config.value.label && config.value.label.length > 0 ? config.value.label : props.server.id))
/**
 * The link follows the hostname this page was reached at when the entry binds every interface: its
 * LAN address is unroutable for a viewer arriving over a public name or a tunnel. See `@shared/server-url`.
 */
const serverUrl = computed(() => browserServerUrl(props.server, pageHostname()))
const series = computed(() => control.seriesOf(props.workspaceId, props.server.id))
const lines = ref<LogLine[]>([])
const busy = ref(false)

watch(() => [props.workspaceId, props.server.id] as const, ([workspaceId, id], previous) => {
  if (previous !== undefined)
    unwatchLogs(previous[0], previous[1])
  lines.value = watchLogs(workspaceId, id)
}, { immediate: true })

onScopeDispose(() => unwatchLogs(props.workspaceId, props.server.id))

const commandLine = computed(() => `${config.value.command} ${config.value.args.join(' ')}`.trim())

const uptime = computed(() => (props.server.startedAt === null || props.server.status !== 'running'
  ? '—'
  : formatUptime(props.now - props.server.startedAt)))

const retryIn = computed(() => (props.server.nextRetryAt === null ? null : relativeFrom(props.server.nextRetryAt, props.now)))

const history = computed(() => [...props.server.history.events].reverse().slice(0, 24))

/** Start is refused for a running entry. */
const canStart = computed(() => config.value.enabled && !['running', 'starting', 'stopping'].includes(props.server.status))

/** `none` and `listening` are this UI's words for an entry without a port and for its own listener. */
const portWord = computed(() => {
  const reading = portReading(props.server)
  return reading === 'none' ? 'no port' : reading
})

/** The failed run's own last words: `lastError` says *that* it crashed, these usually say why. */
const crashLines = computed(() => crashExcerpt(props.server.lastStderr))
const outputPane = ref<HTMLElement | null>(null)

async function jumpToOutput(): Promise<void> {
  await nextTick()
  outputPane.value?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

/** Frees the port a blocked entry wants; the panel refuses anything it supervises itself. */
async function freePort(): Promise<void> {
  busy.value = true
  try {
    const outcome = await control.freePort(props.workspaceId, props.server.id)
    if (!outcome.ok)
      flash(outcome.error, 'error')
    else
      flash(outcome.value.free ? `port ${outcome.value.port} is free` : `port ${outcome.value.port} is still held`, outcome.value.free ? 'info' : 'error')
  }
  finally {
    busy.value = false
  }
}

async function enable(): Promise<void> {
  const outcome = await control.setEnabled(props.workspaceId, props.server.id, true)
  if (!outcome.ok)
    flash(outcome.error, 'error')
}

const bindOptions = computed(() => {
  const options = [
    { value: 'local', label: 'local · 127.0.0.1' },
    { value: 'lan', label: 'lan · 0.0.0.0' },
  ]
  const current = config.value.bind
  if (current !== 'local' && current !== 'lan')
    options.push({ value: current, label: current })
  return options
})

/**
 * The readings of the process that is running *now*. Read through the shared predicate, because an
 * older panel can keep them across an adopted entry's stop.
 */
const readings = computed(() => liveReadings(props.server))
const cpuPercent = computed(() => readings.value.cpuPercent)
const rssBytes = computed(() => readings.value.rssBytes)
const responseMs = computed(() => readings.value.responseMs)

/** CPU counts cores, so the colour is a share of this machine, as in `ServerList`. */
function cpuColor(): string {
  return CPU_STROKE[cpuBand(cpuPercent.value, control.host.value?.cpus)]
}

/** The probe's number and its sparkline are one reading, so both read `probeBand`, as `ServerList` does. */
const probeVerdict = computed(() => probeBand(responseMs.value))
/** Whether this entry has deploy steps, and how its last deploy went. */
const deploy = computed(() => props.server.deploy)
/** With the server it is about: this view is reused for the next one chosen, and a deploy outlasts that. */
const deployError = ref<{ key: string, text: string, failure?: DeployFailure | null } | null>(null)

const jobError = ref<string | null>(null)

/** Runs the deploy and **waits**: the answer names the step that failed, and is shown beside the button. */
async function runDeploy(): Promise<void> {
  busy.value = true
  deployError.value = null
  const key = serverKey(props.workspaceId, props.server.id)
  try {
    const { restart } = await control.deploy(props.workspaceId, props.server.id)
    if (restart?.outcome === 'refused')
      deployError.value = { key, text: `the steps finished, but the restart was refused: ${restart.error ?? 'unknown'}` }
  }
  catch (caught) {
    deployError.value = { key, text: caught instanceof Error ? caught.message : String(caught), failure: caught instanceof RequestError ? deployFailureOf(caught.detail) : null }
  }
  finally {
    busy.value = false
  }
}

async function act(action: 'start' | 'stop' | 'restart'): Promise<void> {
  busy.value = true
  try {
    await control.act(props.workspaceId, props.server.id, action)
  }
  finally {
    busy.value = false
  }
}

/**
 * The checkbox and the select are plain `:checked`/`:value` bindings, so a refused change leaves
 * the control showing what was asked for, not what the entry is: put it back and say why.
 */
async function toggle(event: Event, apply: (value: boolean) => Promise<Outcome<unknown>>): Promise<void> {
  const box = event.target as HTMLInputElement
  const wanted = box.checked
  const outcome = await apply(wanted)
  if (!outcome.ok) {
    box.checked = !wanted
    flash(outcome.error, 'error')
  }
}

function toggleEnabled(event: Event): Promise<void> {
  return toggle(event, enabled => control.setEnabled(props.workspaceId, props.server.id, enabled))
}

function toggleAutostart(event: Event): Promise<void> {
  return toggle(event, autostart => control.setAutostart(props.workspaceId, props.server.id, autostart))
}

async function changeBind(event: Event): Promise<void> {
  const select = event.target as HTMLSelectElement
  const bind: Bind | null = parseBind(select.value)
  const outcome = bind === null
    ? { ok: false as const, error: `${select.value} is not a bind address` }
    : await control.setBind(props.workspaceId, props.server.id, bind)
  if (!outcome.ok) {
    select.value = config.value.bind
    flash(outcome.error, 'error')
  }
}

async function remove(): Promise<void> {
  const id = props.server.id
  const outcome = await control.remove(props.workspaceId, id)
  flash(outcome.ok ? `removed ${id}` : outcome.error, outcome.ok ? 'info' : 'error')
}

async function snooze(minutes: number | null): Promise<void> {
  busy.value = true
  const outcome = await control.snooze(props.workspaceId, props.server.id, minutes)
  busy.value = false
  if (!outcome.ok)
    flash(outcome.error, 'error')
}

function edit(): void {
  void router.push(workspacePath(props.workspaceId, 'servers', props.server.id))
}

async function clearBuffer(): Promise<void> {
  const id = props.server.id
  const outcome = await control.clearLogs(props.workspaceId, id)
  flash(outcome.ok ? `${id}: buffered logs cleared` : outcome.error, outcome.ok ? 'info' : 'error')
}
</script>

<template>
  <div class="split__half--detail">
    <div class="detailbox">
      <div v-for="part in liveProcessParts(server)" :key="part.role" class="detailbox__row">
        <span class="detailbox__k">{{ part.role }}</span>
        <span class="detailbox__v">
          {{ part.cpuPercent === null ? '—' : `${part.cpuPercent.toFixed(1)}%` }} CPU ·
          {{ briefBytes(part.rssBytes) }} RSS · {{ part.processes }} procs
        </span>
      </div>
      <div class="row">
        <span class="led" :class="ledClass(server.status)" />
        <span class="mono" style="color: var(--text-hi); font-size: 14px">{{ label }}</span>
        <span class="faint mono">{{ server.id }}</span>
        <StatusChip :status="server.status" :asleep="isAsleep(server)" />
        <span v-if="!config.enabled" class="chip chip--neutral">disabled</span>
        <!--
          The config on disk is not what this process is running: a save writes config only. The
          restart button below is the fix.
        -->
        <span v-if="server.restartRequired" class="chip chip--warn" title="the command, args, environment, port or a stop setting changed since this process started">
          restart to apply
        </span>
        <HealthChip :health="server.health" />
        <span v-if="config.persistent" class="chip chip--neutral" title="runs under its own nanny: it survives a panel stop, and `down` reports it instead of stopping it">persistent</span>
        <span class="view__spacer" />
        <a v-if="serverUrl" class="chip chip--accent" :href="serverUrl" target="_blank" rel="noreferrer">{{ serverUrl }}</a>
      </div>

      <div class="row actions--start">
        <button type="button" class="btn btn--sm btn--primary" :disabled="busy || !canStart" @click="act('start')">
          start <kbd class="kbd">s</kbd>
        </button>
        <button type="button" class="btn btn--sm" :disabled="busy || server.status === 'stopped'" @click="act('stop')">
          stop <kbd class="kbd">x</kbd>
        </button>
        <button type="button" class="btn btn--sm" :disabled="busy || !config.enabled" @click="act('restart')">
          restart <kbd class="kbd">r</kbd>
        </button>
        <!-- Only for an entry that declares steps: otherwise the button would always refuse. -->
        <button
          v-if="deploy !== undefined"
          type="button"
          class="btn btn--sm"
          :disabled="busy || deploy.running === true"
          @click="runDeploy"
        >
          {{ deploy.running === true ? 'deploying…' : 'deploy' }}
        </button>
        <span class="faint">|</span>
        <button type="button" class="btn btn--sm" @click="edit">
          edit config <kbd class="kbd">e</kbd>
        </button>
        <button
          type="button"
          class="btn btn--sm"
          :class="{ 'btn--on': drawerOpen }"
          title="live log drawer (l)"
          @click="drawerOpen = !drawerOpen"
        >
          logs
        </button>
        <span class="view__spacer" />
        <button type="button" class="btn btn--sm btn--ghost" title="clear the in-memory buffer (c)" @click="clearBuffer">
          clear buffer
        </button>
        <ConfirmButton
          label="remove"
          confirm-label="confirm remove"
          tone="danger"
          title="Remove this server?"
          hint="It leaves servers.config.json: its process stops, and its logs and crash history are deleted."
          :disabled="busy"
          @confirm="remove"
        />
      </div>

      <div class="row">
        <label class="row" style="gap: 0.3rem">
          <input type="checkbox" :checked="config.autostart" :disabled="busy" @change="toggleAutostart">
          <span class="faint">autostart</span>
        </label>
        <label class="row" style="gap: 0.3rem">
          <input type="checkbox" :checked="config.enabled" :disabled="busy" @change="toggleEnabled">
          <span class="faint">enabled</span>
        </label>
        <label class="row" style="gap: 0.3rem">
          <span class="faint">bind</span>
          <select :value="config.bind" :disabled="busy" @change="changeBind">
            <option v-for="option in bindOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </label>
        <span v-if="server.snoozedUntil !== undefined" class="row" style="gap: 0.3rem">
          <span class="chip chip--warn" title="trouble that still stands is told when the time is up">no alerts until {{ formatDateTime(server.snoozedUntil) }}</span>
          <button type="button" class="btn btn--sm" :disabled="busy" @click="snooze(null)">
            resume
          </button>
        </span>
        <label v-else class="row" style="gap: 0.3rem">
          <span class="faint">snooze alerts</span>
          <select value="" :disabled="busy" @change="snooze(Number(($event.target as HTMLSelectElement).value) * 60)">
            <option value="" disabled>
              for…
            </option>
            <option v-for="hours in [1, 8, 24]" :key="hours" :value="hours">
              {{ hours }} h
            </option>
          </select>
        </label>
      </div>

      <div v-if="deployError?.key === serverKey(workspaceId, server.id)" class="note note--error">
        {{ deployError.text }}
        <template v-if="deployError.failure">
          <pre class="crash-lines faint">{{ deployError.failure.command }}</pre>
          <template v-if="deployError.failure.output?.length">
            its last lines:
            <pre class="crash-lines">{{ deployError.failure.output.join('\n') }}</pre>
          </template>
        </template>
      </div>
      <p v-if="jobError" class="note note--error">
        {{ jobError }}
      </p>
      <div v-if="server.lastError" class="note note--error">
        <div class="row">
          <span>{{ server.lastError }}</span>
          <span class="view__spacer" />
          <button v-if="crashLines.length > 0" type="button" class="btn btn--xs btn--ghost" @click="jumpToOutput">
            jump to output
          </button>
          <ConfirmButton
            v-if="server.status === 'conflict' && config.port !== null"
            :label="`free port ${config.port}`"
            confirm-label="free the port"
            tone="danger"
            :title="`Free port ${config.port}?`"
            hint="Ends whatever process holds the port. The panel refuses if it is one of its own servers."
            :disabled="busy"
            @confirm="freePort"
          />
        </div>
        <pre v-if="crashLines.length > 0" class="crash-lines">{{ crashLines.join('\n') }}</pre>
      </div>
      <p v-if="server.health === 'unhealthy'" class="note note--warn">
        health probe not answering
        <template v-if="server.unhealthySince !== null">
          for {{ formatDuration(now - server.unhealthySince) }}
        </template>
        ·
        <template v-if="retryIn">
          next try {{ retryIn }}
        </template>
        <template v-else>
          waiting for the next probe
        </template>
      </p>
      <div v-if="!config.enabled" class="note row">
        <span>disabled — start/restart are refused until it is enabled again</span>
        <span class="view__spacer" />
        <button type="button" class="btn btn--xs btn--primary" :disabled="busy" @click="enable">
          enable
        </button>
      </div>
    </div>

    <div class="metrics">
      <div class="metric">
        <div class="metric__k">
          pid
        </div>
        <div class="metric__v">
          {{ server.pid ?? '—' }}
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          uptime
        </div>
        <div class="metric__v">
          {{ uptime }}
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          restarts
        </div>
        <div class="metric__v">
          {{ server.restarts }}<span class="metric__sub">/{{ server.maxRetries }}</span>
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          port
        </div>
        <div class="metric__v metric__v--dim">
          {{ config.port ?? '—' }} <span class="metric__sub">{{ portWord }}</span>
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          probe
        </div>
        <div class="metric__v" :class="PROBE_VALUE_CLASS[probeVerdict]">
          {{ formatMs(responseMs) }}
        </div>
        <Sparkline :values="series.probe" :color="PROBE_STROKE[probeVerdict]" :width="92" :height="16" />
      </div>
      <div class="metric">
        <div class="metric__k">
          cpu
        </div>
        <div class="metric__v" :class="CPU_VALUE_CLASS[cpuBand(cpuPercent, control.host.value?.cpus)]">
          {{ cpuPercent === null ? '—' : `${cpuPercent.toFixed(0)}%` }}
        </div>
        <Sparkline :values="series.cpu" :color="cpuColor()" :width="92" :height="16" />
      </div>
      <div class="metric">
        <div class="metric__k">
          rss
        </div>
        <div class="metric__v">
          {{ briefBytes(rssBytes) }}
        </div>
        <Sparkline :values="series.rss" color="var(--accent)" :width="92" :height="16" />
      </div>
      <div class="metric">
        <div class="metric__k">
          procs
        </div>
        <div class="metric__v metric__v--dim">
          {{ readings.processes ?? '—' }}
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          buffered
        </div>
        <div class="metric__v metric__v--dim">
          {{ server.bufferedLines }}<span class="metric__sub"> ln</span>
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          24h up
        </div>
        <div class="metric__v">
          {{ formatRatio(server.history.uptimeRatio) }}
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          24h crashes
        </div>
        <div class="metric__v" :class="server.history.crashes > 0 ? 'metric__v--danger' : ''">
          {{ server.history.crashes }}
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          forced
        </div>
        <div class="metric__v metric__v--dim">
          {{ server.history.forcedRestarts }}
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          last crash
        </div>
        <div class="metric__v metric__v--dim">
          {{ formatAgo(server.history.lastCrashAt, now) }}
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          last exit
        </div>
        <div class="metric__v metric__v--dim">
          {{ formatAgo(server.history.lastExitAt, now) }}
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          last runtime
        </div>
        <div class="metric__v metric__v--dim">
          {{ server.history.lastRuntimeMs === null ? '—' : formatDuration(server.history.lastRuntimeMs) }}
        </div>
      </div>
      <div class="metric">
        <div class="metric__k">
          exit
        </div>
        <div class="metric__v metric__v--dim">
          {{ server.exitCode ?? server.exitSignal ?? '—' }}
        </div>
      </div>
    </div>

    <div class="detailbox">
      <div class="detailbox__row">
        <span class="detailbox__k">command</span>
        <span class="detailbox__v"><code class="cmdline">{{ commandLine }}</code></span>
      </div>
      <div class="detailbox__row">
        <span class="detailbox__k">cwd</span>
        <span class="detailbox__v">{{ config.cwd }}</span>
      </div>
      <div class="detailbox__row">
        <span class="detailbox__k">env</span>
        <span class="detailbox__v">
          <template v-if="Object.keys(config.env).length === 0">none</template>
          <template v-else>{{ Object.keys(config.env).join(' · ') }}</template>
        </span>
      </div>
      <div class="detailbox__row">
        <span class="detailbox__k">data envs</span>
        <span class="detailbox__v">
          <template v-if="Object.keys(config.dataEnvs).length === 0">none</template>
          <template v-else>{{ Object.entries(config.dataEnvs).map(([key, value]) => `${key}=${value}`).join(' · ') }}</template>
        </span>
      </div>
      <div v-if="config.envFile.length > 0" class="detailbox__row">
        <span class="detailbox__k">env file</span>
        <span class="detailbox__v">{{ config.envFile }}</span>
      </div>
      <div v-if="config.dependsOn.length > 0" class="detailbox__row">
        <span class="detailbox__k">starts after</span>
        <span class="detailbox__v deps">
          <span v-for="id in config.dependsOn" :key="id" class="chip chip--neutral">{{ id }}</span>
        </span>
      </div>
      <div class="detailbox__row">
        <span class="detailbox__k">health</span>
        <span class="detailbox__v">
          <template v-if="!config.health.enabled">off</template>
          <template v-else>
            {{ config.health.mode }} · every {{ formatMs(config.health.intervalMs) }} · timeout {{ formatMs(config.health.timeoutMs) }}
            · {{ config.health.unhealthyThreshold }} fails
            <template v-if="config.health.forceRestartAfterMs > 0"> · force restart after {{ formatDuration(config.health.forceRestartAfterMs) }}</template>
            <template v-if="config.health.mode === 'http'">
              · {{ config.health.http.method }} {{ config.health.http.path }}
              · expect {{ config.health.http.expectStatus ?? `below ${config.health.http.expectStatusBelow}` }}
              <template v-if="config.health.http.expectBody.length > 0"> · body contains "{{ config.health.http.expectBody }}"</template>
            </template>
            · start window {{ formatDuration(config.health.startTimeoutMs) }}
          </template>
        </span>
      </div>
      <div class="detailbox__row">
        <span class="detailbox__k">restart</span>
        <span class="detailbox__v">
          <template v-if="!config.restart.enabled">off</template>
          <template v-else>
            {{ config.restart.maxRetries }} retries · base {{ formatMs(config.restart.baseDelayMs) }} · x{{ config.restart.factor }}
            · max {{ formatMs(config.restart.maxDelayMs) }} · reset after {{ formatDuration(config.restart.resetAfterMs) }}
          </template>
        </span>
      </div>
      <div class="detailbox__row">
        <span class="detailbox__k">stop</span>
        <span class="detailbox__v">
          {{ config.stop.signal }} · grace {{ formatMs(config.stop.graceMs) }}
          <template v-if="config.stop.killGroup"> · process group</template>
          <template v-if="config.stop.killPortHolders"> · kill port holders</template>
        </span>
      </div>
      <div class="detailbox__row">
        <span class="detailbox__k">resources</span>
        <span class="detailbox__v">
          <template v-if="config.resources.maxRssBytes > 0">restart over {{ briefBytes(config.resources.maxRssBytes) }} RSS</template>
          <template v-else>no rss guard</template>
        </span>
      </div>
      <div class="detailbox__row">
        <span class="detailbox__k">bootstrap</span>
        <span class="detailbox__v">
          <template v-if="config.bootstrap">{{ config.bootstrap.command }} {{ config.bootstrap.args.join(' ') }}
            <span class="faint">· {{ formatDuration(config.bootstrap.timeoutMs) }}<template v-if="config.bootstrap.runOnce"> · once</template></span>
          </template>
          <template v-else>none</template>
        </span>
      </div>
      <div v-if="config.backupPaths.length > 0" class="detailbox__row">
        <span class="detailbox__k">backups</span>
        <span class="detailbox__v">{{ config.backupPaths.join(' · ') }}</span>
      </div>
      <div class="detailbox__row">
        <span class="detailbox__k">log buffer</span>
        <span class="detailbox__v">{{ config.logBufferLines }} lines · on conflict: {{ config.onPortConflict }}</span>
      </div>
    </div>

    <UsageHistory :server="server" :workspace-id="workspaceId" />

    <div class="pane">
      <div class="pane__head">
        <span class="pane__title">history</span>
        <span class="faint mono">24h · up {{ formatRatio(server.history.uptimeRatio) }} · {{ server.history.crashes }} crashes</span>
      </div>
      <div class="pane__body">
        <HistoryList :events="history" :now="now" />
      </div>
    </div>

    <div ref="outputPane" class="pane" style="flex: 1; min-height: 150px">
      <div class="pane__head">
        <span class="pane__title">live output</span>
        <span class="faint mono">{{ server.status === 'running' ? 'streaming' : 'buffered' }}</span>
      </div>
      <LogPane :lines="lines" live :empty="server.status === 'running' ? 'waiting for output…' : 'no buffered output'" />
    </div>
  </div>
</template>
