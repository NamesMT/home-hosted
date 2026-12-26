<script setup lang="ts">
import type { HealthState, ServerView } from '@shared/contracts'
import { cpuBand } from '@shared/cpu-scale'
import { portReading } from '@shared/port-reading'
import { probeBand } from '@shared/probe-latency'
import { isAsleep } from '@shared/server-form'
import { liveReadings } from '@shared/server-readings'
import Sparkline from '@/components/Sparkline.vue'
import StatusChip from '@/components/StatusChip.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { useUi } from '@/composables/useUi'
import { briefBytes, formatRatio, formatUptime } from '@/lib/format'
import { CPU_STROKE, ledClass, PROBE_CELL_CLASS } from '@/lib/tones'

const props = defineProps<{
  servers: ServerView[]
  total: number
  workspaceId: string
  configPath: string | null
}>()

const emit = defineEmits<{
  select: [id: string]
  edit: [id: string]
  act: [id: string, action: 'start' | 'stop' | 'restart']
}>()

const control = useControlPlane()
const { selectedId, filter } = useUi()

// One process's numbers, so a stopped entry has none. Read through the shared predicate, because an
// older panel can keep them across an adopted entry's stop.
function cpuText(server: ServerView): string {
  const value = liveReadings(server).cpuPercent
  return value === null ? '—' : `${value.toFixed(0)}%`
}

function probeText(server: ServerView): string {
  const value = liveReadings(server).responseMs
  return value === null ? '—' : `${value}ms`
}

function uptimeText(server: ServerView): string {
  if (server.startedAt === null || server.status !== 'running')
    return '—'
  return formatUptime(control.now.value - server.startedAt)
}

/** The same gate as the detail pane: Start is for an entry that is enabled and not already up. */
function canStart(server: ServerView): boolean {
  return server.config.enabled && !['running', 'starting', 'stopping'].includes(server.status)
}

function healthLed(health: HealthState): string {
  return {
    disabled: 'led--stopped',
    unknown: 'led--stopped',
    healthy: 'led--healthy',
    unhealthy: 'led--unhealthy',
  }[health] ?? 'led--stopped'
}

/**
 * CPU is summed over the entry's process tree, so it counts *cores*: 400% is four cores busy. The
 * band is a share of this machine.
 */
function cpuColor(server: ServerView): string {
  return CPU_STROKE[cpuBand(liveReadings(server).cpuPercent, control.host.value?.cpus)]
}
</script>

<template>
  <div class="split__half--list">
    <div class="tblwrap">
      <table class="tbl">
        <thead>
          <tr>
            <th class="tbl__gutter" />
            <th class="tbl__keep tbl__keep--after-gutter">
              id
            </th>
            <th>state</th>
            <th class="num">
              pid
            </th>
            <th class="num">
              port
            </th>
            <th>bind</th>
            <th class="num">
              uptime
            </th>
            <th class="num">
              rst
            </th>
            <th>cpu</th>
            <th>rss</th>
            <th class="num">
              probe
            </th>
            <th class="num">
              24h up
            </th>
            <th class="tbl__actions">
              act
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="server in props.servers"
            :key="server.id"
            :class="{ 'is-selected': server.id === selectedId, 'is-dim': !server.config.enabled }"
            @click="emit('select', server.id)"
            @dblclick="emit('select', server.id); emit('edit', server.id)"
          >
            <td class="tbl__gutter">
              <span class="led" :class="ledClass(server.status)" />
            </td>
            <td class="tbl__keep tbl__keep--after-gutter">
              <span class="id">{{ server.id }}</span>
              <span v-if="server.config.label" class="dim label">{{ server.config.label }}</span>
            </td>
            <td>
              <StatusChip :status="server.status" :asleep="isAsleep(server)" />
              <span
                class="led"
                :class="healthLed(server.health)"
                :title="`health: ${server.health}`"
                style="margin-left: 5px"
              />
            </td>
            <td class="num">
              {{ server.pid ?? '—' }}
            </td>
            <td class="num" :class="{ accent: server.portState === 'in-use' }" :title="portReading(server)">
              {{ server.config.port ?? '—' }}
            </td>
            <td class="dim" :title="server.bindHost">
              {{ server.bindHost }}
            </td>
            <td class="num">
              {{ uptimeText(server) }}
            </td>
            <td class="num">
              {{ server.restarts }}<span class="faint">/{{ server.maxRetries }}</span>
            </td>
            <td>
              <span class="row" style="gap: 0.35rem">
                <Sparkline :values="control.seriesOf(workspaceId, server.id).cpu" :color="cpuColor(server)" :width="54" :height="13" />
                <span class="num mono">{{ cpuText(server) }}</span>
              </span>
            </td>
            <td>
              <span class="row" style="gap: 0.35rem">
                <Sparkline :values="control.seriesOf(workspaceId, server.id).rss" color="var(--accent)" :width="54" :height="13" />
                <span class="num mono">{{ briefBytes(liveReadings(server).rssBytes) }}</span>
              </span>
            </td>
            <td class="num" :class="PROBE_CELL_CLASS[probeBand(liveReadings(server).responseMs)]">
              {{ probeText(server) }}
            </td>
            <td class="num">
              {{ formatRatio(server.history.uptimeRatio) }}
            </td>
            <td class="tbl__actions">
              <span class="rowbtns">
                <!-- The letter is the keyboard shortcut; the name is what a screen reader says. -->
                <button type="button" class="btn btn--xs btn--icon" title="start (s)" :aria-label="`start ${server.id}`" :disabled="!canStart(server)" @click.stop="emit('act', server.id, 'start')">s</button>
                <button type="button" class="btn btn--xs btn--icon" title="stop (x)" :aria-label="`stop ${server.id}`" :disabled="server.status === 'stopped'" @click.stop="emit('act', server.id, 'stop')">x</button>
                <button type="button" class="btn btn--xs btn--icon" title="restart (r)" :aria-label="`restart ${server.id}`" :disabled="!server.config.enabled" @click.stop="emit('act', server.id, 'restart')">r</button>
                <button type="button" class="btn btn--xs btn--icon" title="edit config (e)" :aria-label="`edit ${server.id}`" @click.stop="emit('select', server.id); emit('edit', server.id)">e</button>
              </span>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="total === 0" class="empty">
        no servers configured — press <kbd class="kbd">a</kbd> to add one, or edit
        <code>{{ configPath ?? '—' }}</code>
      </p>
      <p v-else-if="props.servers.length === 0" class="empty">
        nothing matches “{{ filter }}”
      </p>
    </div>
  </div>
</template>
