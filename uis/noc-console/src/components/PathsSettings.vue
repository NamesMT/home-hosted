<script setup lang="ts">
import { computed } from 'vue'
import { useControlPlane } from '@/composables/useControlPlane'

/** Where everything is on disk, and the diagnostic pages. */
defineProps<{ settingsPath: string }>()

const control = useControlPlane()
const workspaces = computed(() => control.workspaces.value)
const panelUrl = computed(() => control.control.value?.url ?? '—')
</script>

<template>
  <section class="pane">
    <div class="pane__head">
      <span class="pane__title">paths</span>
      <span class="view__spacer" />
      <span class="faint">read-only</span>
    </div>
    <div class="pane__body">
      <div class="group">
        <div class="stack">
          <div class="row">
            <span class="faint paths__key">data root</span>
            <code class="truncate" :title="control.dataRoot.value">{{ control.dataRoot.value || '—' }}</code>
          </div>
          <div class="row">
            <span class="faint paths__key">settings</span>
            <code class="truncate" :title="settingsPath">{{ settingsPath }}</code>
          </div>
          <div class="row">
            <span class="faint paths__key">project</span>
            <code class="truncate" :title="control.projectDir.value">{{ control.projectDir.value || '—' }}</code>
          </div>
          <div class="row">
            <span class="faint paths__key">panel</span>
            <code class="truncate" :title="panelUrl">{{ panelUrl }}</code>
          </div>
        </div>

        <div class="group__head">
          <span class="group__title">workspace files</span>
          <span class="group__note">each workspace owns its own config, settings and logs</span>
        </div>
        <div v-for="workspace in workspaces" :key="workspace.id" class="stack">
          <div class="row">
            <span class="faint paths__key truncate">{{ workspace.label }}</span>
            <span class="mono truncate" :title="workspace.configPath">{{ workspace.configPath }}</span>
          </div>
          <div class="row">
            <span class="faint paths__key truncate">{{ workspace.id }} settings</span>
            <span class="mono truncate" :title="workspace.settingsPath">{{ workspace.settingsPath }}</span>
          </div>
          <div class="row">
            <span class="faint paths__key truncate">{{ workspace.id }} logs</span>
            <span class="mono truncate" :title="workspace.logsDir">{{ workspace.logsDir }}</span>
          </div>
        </div>

        <div class="group__head">
          <span class="group__title">diagnostics</span>
        </div>
        <div class="row">
          <a class="btn btn--xs" href="/openapi/ui" target="_blank" rel="noreferrer">openapi browser</a>
          <a class="btn btn--xs" href="/openapi/spec.json" target="_blank" rel="noreferrer">openapi spec</a>
          <a class="btn btn--xs" href="/healthz" target="_blank" rel="noreferrer">healthz</a>
          <a class="btn btn--xs" href="/api/metrics" target="_blank" rel="noreferrer">prometheus metrics</a>
        </div>
        <p class="note">
          <code>/healthz</code> and <code>/openapi/*</code> answer without a session;
          <code>/api/metrics</code> uses this one.
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.paths__key {
  min-width: 8rem;
}
</style>
