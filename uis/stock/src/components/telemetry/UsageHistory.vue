<script setup lang="ts">
import type { ServerView } from '@shared/contracts'
import type { HistoryType } from '@/lib/status'
import { chartShape, niceCeiling, usageEventCounts, xPercent } from '@shared/usage-chart'
import { summarizeUsage } from '@shared/usage-history'
import { useUsageHistory } from '@ui-shared/useUsageHistory'
import { computed, ref } from 'vue'
import UsagePlot from '@/components/telemetry/UsagePlot.vue'
import Panel from '@/components/ui/Panel.vue'
import SegmentedControl from '@/components/ui/SegmentedControl.vue'
import { t } from '@/i18n'
import * as api from '@/lib/api'
import { formatBytesShort, formatCpuPercent, formatDateTime } from '@/lib/format'
import { HISTORY_TYPE_LABEL_KEY } from '@/lib/status'

const props = defineProps<{ server: ServerView, workspaceId: string }>()

const RANGES = [
  { value: '1', labelKey: 'usage.range1h' },
  { value: '24', labelKey: 'usage.range24h' },
  { value: '168', labelKey: 'usage.range7d' },
]
const ranges = computed(() => RANGES.map(range => ({ value: range.value, label: t(range.labelKey) })))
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
/** `formatBytesShort` counts in thousands, so a round number of bytes reads as one. */
const memoryTop = computed(() => niceCeiling(summary.value.rss?.max ?? 0))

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

function eventLabel(type: string): string {
  const key = HISTORY_TYPE_LABEL_KEY[type as HistoryType]
  return key === undefined ? type : t(key)
}

/** One entry per kind of mark on the charts, so the dashes can be told apart. */
const legend = computed(() => [...new Set((usage.value?.events ?? []).map(event => event.type))])

const overview = computed(() => {
  const { cpu, rss } = summary.value
  const { crashes, restarts } = usageEventCounts(usage.value?.events ?? [])
  return [
    ...(cpu === null ? [] : [t('usage.cpuSummary', { average: formatCpuPercent(cpu.avg), peak: formatCpuPercent(cpu.max) })]),
    ...(rss === null ? [] : [t('usage.memorySummary', { lowest: formatBytesShort(rss.min), peak: formatBytesShort(rss.max) })]),
    t('usage.eventSummary', { crashes, restarts }),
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
    ...(value?.cpuAvg === undefined ? [] : [t('usage.cpuSummary', { average: formatCpuPercent(value.cpuAvg), peak: formatCpuPercent(value.cpuMax ?? value.cpuAvg) })]),
    ...(value?.rssMax === undefined ? [] : [t('usage.memoryReading', { peak: formatBytesShort(value.rssMax) })]),
    ...(value === null ? [t('usage.noReading')] : []),
    ...span.events.map(event => eventLabel(event.type)),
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

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    leave()
    return
  }
  const spans = STEPS[event.key]
  if (spans === undefined)
    return
  event.preventDefault()
  step(spans)
}
</script>

<template>
  <Panel>
    <template #header>
      <h2 class="text-sm font-semibold text-ink">
        {{ t('usage.title') }}
      </h2>
      <p class="text-2xs text-muted">
        {{ t('usage.description') }}
      </p>
    </template>
    <template v-if="!unsupported" #actions>
      <SegmentedControl v-model="hours" :options="ranges" :label="t('usage.range')" />
    </template>

    <p v-if="unsupported" class="text-2xs text-faint">
      {{ t('usage.unsupported') }}
    </p>
    <template v-else>
      <p v-if="error !== null" class="mb-2 text-2xs text-danger">
        {{ t('usage.failed', { error }) }}
      </p>
      <p v-if="loading" class="text-2xs text-faint">
        {{ t('common.loading') }}
      </p>
      <div v-else-if="usage !== null && empty" data-empty class="py-3 text-center">
        <p class="text-xs text-muted">
          {{ t('usage.empty') }}
        </p>
        <p class="text-2xs text-faint">
          {{ t('usage.emptyHint') }}
        </p>
      </div>
      <template v-else-if="usage !== null && charts !== null">
        <p data-readout aria-live="polite" class="mb-3 min-h-8 text-2xs leading-4 text-muted sm:min-h-4">
          {{ readout }}
        </p>
        <div
          class="space-y-3 rounded-control focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
          tabindex="0"
          role="group"
          :aria-label="t('usage.chartLabel', { summary: overview })"
          @keydown="onKeydown"
          @blur="leave"
        >
          <UsagePlot
            :label="`${t('common.cpu')} · ${t('usage.average')} / ${t('usage.peak')}`"
            :top="formatCpuPercent(cpuTop)"
            :shape="charts.cpu"
            :peak="charts.cpuPeak"
            :markers="charts.markers"
            :cursor="reading?.x ?? null"
            color-class="text-cpu"
            @point="point"
            @leave="leave"
          />
          <UsagePlot
            :label="t('views.serverDetail.memoryRss')"
            :top="formatBytesShort(memoryTop)"
            :shape="charts.memory"
            :markers="charts.markers"
            :cursor="reading?.x ?? null"
            color-class="text-mem"
            @point="point"
            @leave="leave"
          />
        </div>
        <div class="mt-1 flex justify-between font-mono text-2xs text-faint" aria-hidden="true">
          <span v-for="(tick, index) in ticks" :key="index">{{ tick }}</span>
        </div>
        <ul v-if="legend.length > 0" class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-2xs text-muted">
          <li v-for="type in legend" :key="type" class="flex items-center gap-1">
            <span
              aria-hidden="true"
              class="font-mono leading-none"
              :class="type === 'crash' ? 'text-danger' : type === 'forced-restart' ? 'text-warn' : type === 'exit' ? 'text-faint' : 'text-muted'"
            >{{ type === 'crash' ? '✕' : '┆' }}</span>
            {{ eventLabel(type) }}
          </li>
        </ul>
      </template>
    </template>
  </Panel>
</template>
