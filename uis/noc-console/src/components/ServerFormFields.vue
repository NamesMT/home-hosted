<script setup lang="ts">
import type { FieldKey, FormModel, FormVariant } from '@/lib/serverForm'
import { computed } from 'vue'
import ServerFormBlocks from '@/components/ServerFormBlocks.vue'
import { FORM_LAYOUT } from '@/lib/serverForm'

/**
 * The server form both `AddServerDialog.vue` and `ServerConfigView.vue` draw. Which fields exist in
 * which block, what each is called and how it is drawn all come from `@/lib/serverForm`.
 * The `lifecycle` slot is where an entry point puts its own restart/health/stop markup: the sheet
 * binds typed nested groups, the page flat string boxes.
 */
const props = defineProps<{
  variant: FormVariant
  /** The page's `live bind address` readout; the sheet has no such field. */
  liveBind?: string
  /** The workspace's own `logBufferLines`, for the sheet's inherited placeholder. */
  inheritedLogLines?: number
}>()

/**
 * The entry point's own form object, mutated in place: a `defineModel`, because Vue forbids writing
 * through a prop.
 */
const form = defineModel<FormModel>('form', { required: true })

const sections = computed(() => FORM_LAYOUT[props.variant])

/** Every slot name the layout anchors in this variant, forwarded into the block that owns the anchor. */
const slotNames = computed(() => {
  const names = new Set<string>()
  for (const section of sections.value.flatMap(outer => [outer, ...outer.sections ?? []])) {
    for (const slot of section.slots ?? [])
      names.add(slot.name)
  }
  return [...names]
})

/**
 * The rendered fields by key, so an entry point can move the caret into one. One registry for the
 * whole tree, so the folded half registers into the same map.
 */
const fields = new Map<FieldKey, { focus: () => void }>()

function register(key: FieldKey, instance: unknown): void {
  if (instance && typeof (instance as { focus?: unknown }).focus === 'function')
    fields.set(key, instance as { focus: () => void })
  else
    fields.delete(key)
}

defineExpose({ focusField: (key: FieldKey): void => fields.get(key)?.focus() })
</script>

<template>
  <ServerFormBlocks
    v-model:form="form"
    :variant="variant"
    :sections="sections"
    :live-bind="liveBind"
    :inherited-log-lines="inheritedLogLines"
    :register="register"
  >
    <template #lifecycle>
      <slot name="lifecycle" />
    </template>
    <!-- One named slot per `FormSection.slots` entry, drawn by the block that anchors it. -->
    <template v-for="name in slotNames" :key="name" #[name]>
      <slot :name="name" />
    </template>
  </ServerFormBlocks>
</template>
