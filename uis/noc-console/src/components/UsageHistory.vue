<script setup lang="ts">
import type { ServerView } from '@shared/contracts'
import { chartShape, niceCeiling, usageEventCounts, xPercent } from '@shared/usage-chart'
import { summarizeUsage } from '@shared/usage-history'
import { useUsageHistory } from '@ui-shared/useUsageHistory'
import { computed, ref } from 'vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import UsagePlot from '@/components/UsagePlot.vue'
import * as api from '@/lib/api'
import { briefBytes, formatDateTime, pct } from '@/lib/format'

const props = defineProps<{ server: ServerView, workspaceId: string }>()

const RANGES = [
  { value: '1', label: '1h' },
  { value: '24', label: '24h' },
  { value: '168', label: '7d' },
]
const hours = ref('24')

const { usage, unsupported, error, loading, reading, point, step, leave } = useUsageHistory({
  workspaceId: () => props.workspaceId,
  serverId: () => props.server.id,
  hours: () => Number(hours.value),
  revision: () => `${props.server.status} ${props.server.history.events.at(-1)?.ts ?? ''}`,
  fetchServerUsage: api.fetchServerUsage,
})

const points = computed(() => usage.value?.points ?? [])
const empty = computed(() => points.value.length === 0 && (usage.value?.events.length ?? 0) === 0)
const summary = computed(() => summarizeUsage(points.value))

const cpuTop = computed(() => niceCeiling(summary.value.cpu?.max ?? 0))
/** Rounded in MiB, so the top of the scale reads as a round amount of memory. */
const memoryTop = computed(() => niceCeiling((summary.value.rss?.max ?? 0) / 1024 / 1024) * 1024 * 1024)

const charts = computed(() => {
  const view = usage.value
  if (view === null)
    return null
  return {
    cpu: chartShape(view.points, view, entry => entry.cpuAvg, cpuTop.value),
    cpuPeak: chartShape(view.points, view, entry => entry.cpuMax, cpuTop.value),
    memory: chartShape(view.points, view, entry => entry.rssMax, memoryTop.value),
    markers: view.events.map(event => ({ x: xPercent(event.ts, view), type: event.type })),
  }
})

/** One entry per kind of mark on the charts, so the dashes can be told apart. */
const legend = computed(() => [...new Set((usage.value?.events ?? []).map(event => event.type))])
const legendClass: Record<string, string> = { 'crash': 'danger', 'forced-restart': 'warn', 'exit': 'faint' }

const cpu = (value: number): string => pct(value, value < 10 ? 1 : 0)

const overview = computed(() => {
  const { cpu: load, rss } = summary.value
  const { crashes, restarts } = usageEventCounts(usage.value?.events ?? [])
  return [
    ...(load === null ? [] : [`cpu avg ${cpu(load.avg)}, peak ${cpu(load.max)}`]),
    ...(rss === null ? [] : [`rss ${briefBytes(rss.min)} to ${briefBytes(rss.max)}`]),
    `crashes ${crashes} · starts ${restarts}`,
  ].join(' · ')
})

/** `MM-DD HH:mm`: the year says nothing inside a week. */
const moment = (at: number): string => formatDateTime(at).slice(5, 16)

const readout = computed(() => {
  const span = reading.value
  if (span === null)
    return overview.value
  const { point: value } = span
  return [
    moment(span.at),
    ...(value?.cpuAvg === undefined ? [] : [`cpu avg ${cpu(value.cpuAvg)}, peak ${cpu(value.cpuMax ?? value.cpuAvg)}`]),
    ...(value?.rssMax === undefined ? [] : [`rss ${briefBytes(value.rssMax)}`]),
    ...(value === null ? ['no reading'] : []),
    ...span.events.map(event => event.type),
  ].join(' · ')
})

const ticks = computed(() => {
  const view = usage.value
  if (view === null)
    return []
  // A week's ends and middle are days; a shorter window's are times.
  const cut = Number(hours.value) > 24 ? [5, 10] : [11, 16]
  return [view.from, (view.from + view.to) / 2, view.to].map(at => formatDateTime(at).slice(cut[0], cut[1]))
})

const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 }

/** The console's own keys listen on the window: what the chart reads stays here. */
function onKeydown(event: KeyboardEvent): void {
  const spans = STEPS[event.key]
  if (spans === undefined && !(event.key === 'Escape' && reading.value !== null))
    return
  event.preventDefault()
  event.stopPropagation()
  if (spans === undefined)
    leave()
  else
    step(spans)
}
</script>

<template>
  <div class="pane">
    <div class="pane__head">
      <span class="pane__title">usage</span>
      <span class="view__spacer" />
      <SegmentedControl v-if="!unsupported" v-model="hours" :options="RANGES" label="usage time range" />
    </div>
    <div class="usage">
      <p v-if="unsupported" class="faint">
        this panel does not record usage history; update it to see the charts
      </p>
      <template v-else>
        <p v-if="error !== null" class="note note--error">
          could not read the history: {{ error }}
        </p>
        <p v-if="loading" class="faint">
          loading…
        </p>
        <p v-else-if="usage !== null && empty" class="faint" data-empty>
          no history yet — the panel records readings while this server runs
        </p>
        <template v-else-if="usage !== null && charts !== null">
          <p class="usage__readout mono" data-readout aria-live="polite">
            {{ readout }}
          </p>
          <div
            class="usage__plots"
            tabindex="0"
            role="group"
            :aria-label="`${overview}. Use the left and right arrow keys to read values.`"
            @keydown="onKeydown"
            @blur="leave"
          >
            <UsagePlot
              label="cpu · average / peak"
              :top="cpu(cpuTop)"
              :shape="charts.cpu"
              :peak="charts.cpuPeak"
              :markers="charts.markers"
              :cursor="reading?.x ?? null"
              @point="point"
              @leave="leave"
            />
            <UsagePlot
              label="memory (rss)"
              :top="briefBytes(memoryTop)"
              :shape="charts.memory"
              :markers="charts.markers"
              :cursor="reading?.x ?? null"
              @point="point"
              @leave="leave"
            />
          </div>
          <div class="usage__ticks faint mono" aria-hidden="true">
            <span v-for="(tick, index) in ticks" :key="index">{{ tick }}</span>
          </div>
          <div v-if="legend.length > 0" class="usage__legend faint">
            <span v-for="type in legend" :key="type">
              <span aria-hidden="true" :class="legendClass[type]">{{ type === 'crash' ? '✕' : '┆' }}</span>
              {{ type }}
            </span>
          </div>
        </template>
      </template>
    </div>
  </div>
</template>
