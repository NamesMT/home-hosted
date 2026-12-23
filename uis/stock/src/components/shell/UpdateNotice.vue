<script setup lang="ts">
import type { UpdateView } from '@shared/contracts'
import { ArrowUpCircle } from '@lucide/vue'
import TransText from '@/components/ui/TransText.vue'
import { t } from '@/i18n'

/** A newer release, from the opt-in check. The notes are remote text: interpolated, never rendered as markup. */
defineProps<{ update: UpdateView | null }>()
</script>

<template>
  <div v-if="update?.available" class="flex items-start gap-2 border-b border-line bg-panel-2 px-3 py-1.5 text-2xs leading-4 text-muted sm:px-4">
    <ArrowUpCircle class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
    <div class="min-w-0 flex-1">
      <p>
        <span class="font-medium text-ink">{{ t('notice.update', { version: update.latest }) }}</span>
        <span class="ml-1">
          <TransText k="notice.updateHow">
            <template #install>
              <code>npm install -g home-hosted@latest</code>
            </template>
            <template #restart>
              <code>home-hosted restart</code>
            </template>
          </TransText>
        </span>
        <a v-if="update.releaseUrl" class="ml-1 text-accent underline" :href="update.releaseUrl" target="_blank" rel="noreferrer">{{ t('notice.updateNotes') }}</a>
      </p>
      <details v-if="update.notes.length > 0" class="mt-0.5">
        <summary class="cursor-pointer font-medium text-warn">
          {{ t('notice.updateAct', { count: update.notes.length + update.notesOmitted }) }}
        </summary>
        <ul class="mt-1 flex max-h-40 list-disc flex-col gap-0.5 overflow-y-auto pl-4">
          <li v-for="(note, index) in update.notes" :key="index" class="break-words">
            <span class="font-mono">{{ note.version }}</span> · {{ note.text }}
          </li>
          <li v-if="update.notesOmitted > 0">
            {{ t('notice.updateOmitted', { count: update.notesOmitted }) }}
          </li>
        </ul>
      </details>
    </div>
  </div>
</template>
