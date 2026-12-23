<script setup lang="ts">
import type { UpdateView } from '@shared/contracts'

/** A newer release, from the opt-in check. The notes are remote text: interpolated, never rendered as markup. */
defineProps<{ update: UpdateView | null }>()
</script>

<template>
  <div v-if="update?.available" class="banner">
    <strong>home-hosted {{ update.latest }} is out</strong>
    <span class="faint">update with <code>npm install -g home-hosted@latest</code> (or the way you installed it), then run <code>home-hosted restart</code></span>
    <a v-if="update.releaseUrl" class="changelink" :href="update.releaseUrl" target="_blank" rel="noreferrer">release notes</a>
    <details v-if="update.notes.length > 0" class="banner__more">
      <summary>before you upgrade: {{ update.notes.length + update.notesOmitted }} to act on</summary>
      <ul>
        <li v-for="(note, index) in update.notes" :key="index">
          <span class="mono">{{ note.version }}</span> · {{ note.text }}
        </li>
        <li v-if="update.notesOmitted > 0">
          and {{ update.notesOmitted }} more in the release notes
        </li>
      </ul>
    </details>
  </div>
</template>
