<script setup lang="ts">
import { Command, LogOut, Menu, Monitor, Moon, Search, Sun } from '@lucide/vue'
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuSeparator, DropdownMenuTrigger } from 'reka-ui'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import WorkspaceSwitcher from '@/components/shell/WorkspaceSwitcher.vue'
import AppButton from '@/components/ui/AppButton.vue'
import Tip from '@/components/ui/Tip.vue'
import { useTheme } from '@/composables/useTheme'
import { t } from '@/i18n'
import { cn } from '@/lib/cn'
import { focusRing } from '@/lib/ui'

const props = defineProps<{
  panelUrl: string
  connection: 'connecting' | 'open' | 'closed'
  authenticated: boolean
}>()

const emit = defineEmits<{ menu: [], palette: [], signOut: [] }>()

const route = useRoute()
const theme = useTheme()

const title = computed(() => {
  if (route.name === 'server-detail')
    return `${t('nav.servers')} / ${String(route.params.id ?? '')}`
  // `meta.titleKey` is a catalog key; an older route table may still carry a literal `title`.
  const key = route.meta.titleKey
  return typeof key === 'string' ? t(key) : String(route.meta.title ?? t('app.name'))
})

const themeIcon = computed(() => (theme.preference.value === 'dark' ? Moon : theme.preference.value === 'light' ? Sun : Monitor))
const themeLabel = computed(() => t('theme.label', { theme: t(`theme.${theme.preference.value}`) }))

const dotClass = computed(() => ({
  open: 'bg-ok',
  connecting: 'bg-warn',
  closed: 'bg-danger',
}[props.connection]))

const connectionLabel = computed(() => ({
  open: 'connection.liveUpdates',
  connecting: 'connection.connecting',
  closed: 'connection.reconnecting',
}[props.connection]))
</script>

<template>
  <header class="flex h-13 shrink-0 items-center gap-3 border-b border-line bg-panel/80 px-3 backdrop-blur-sm sm:px-4">
    <button
      type="button"
      class="grid size-8 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink lg:hidden"
      :aria-label="t('topbar.openNavigation')"
      @click="emit('menu')"
    >
      <Menu class="size-4" />
    </button>

    <!--
      `min-w-40` (160 px) is a floor, not a width. `flex-1` let the action cluster's *content* decide how
      much the title got, so it was tuned to English: "Global settings" needs exactly 100 px at 390 px
      wide and 110 px at 640 px, and fitted both times. "Globale Einstellungen" needs 126 px and was
      given 100 px at 390 px and **81 px at 640 px** — narrower on the wider screen, because `sm:flex`
      brings in the search button. A German or Russian title was ellipsised to "Globale Einst…" while the
      English one read in full.
    -->
    <!--
      A `<p>`, not an `<h1>`: every page draws its own `<h1>`, and two per page left a screen reader
      with no single heading to land on. `shrink-[20]`: a long breadcrumb ("Servers / a-long-id")
      gives way before the action cluster does, so the workspace switcher is never the part clipped.
    -->
    <p class="min-w-0 flex-1 shrink-[20] basis-auto truncate text-sm font-semibold tracking-tight text-ink" :title="title" data-route-title>
      {{ title }}
    </p>

    <!--
      The action cluster may shrink below its content width. `shrink-0` here made the row's
      min-content the sum of four 44 px targets plus the workspace trigger's own 96 px
      maximum, which is 246 px beside a 44 px menu button and two 12 px paddings — 326 px on
      a 320 px phone, so the header scrolled sideways (measured in Chromium: `header.scrollWidth`
      326 against a 320 px viewport) and the page title, the element that has to give way,
      was squeezed to **0 px**. `min-w-0`/`shrink` let the cluster give way instead.
    -->
    <div class="flex min-w-0 shrink items-center gap-1.5">
      <button
        type="button"
        :class="cn(
          'hidden h-8 items-center gap-2 rounded-control border border-line bg-panel-2 px-2.5 text-xs text-faint transition-colors duration-150 hover:border-line hover:text-muted sm:flex',
          focusRing,
        )"
        @click="emit('palette')"
      >
        <Search class="size-3.5" />
        <!--
          Capped, so the button does not grow with its translation.
          `topbar.search` is "Search or run a command" in English and "Rechercher ou exécuter une
          commande" in French, and with no cap the button measured **237 px** in English, 266 px in
          German and **302–318 px** in French — which pushed the page title to 131 px of the 136 px it
          needs, so French was ellipsised at every width while English read in full. The `⌘K` hint
          beside it is a fixed marker, so the label is the part that gives way.
        -->
        <span class="max-w-32 truncate pr-6" :title="t('topbar.search')">{{ t('topbar.search') }}</span>
        <kbd class="rounded border border-line bg-page px-1 py-0.5 font-mono text-2xs text-faint">⌘K</kbd>
      </button>

      <Tip :label="t(connectionLabel)">
        <span class="hidden items-center gap-1.5 rounded-control border border-line bg-panel-2 px-2 py-1.5 md:flex">
          <span :class="cn('size-1.5 rounded-full', dotClass)" />
          <span class="font-mono text-2xs text-muted">{{ panelUrl }}</span>
        </span>
      </Tip>

      <Tip :label="themeLabel">
        <AppButton variant="ghost" size="icon-sm" :aria-label="themeLabel" @click="theme.cycle()">
          <component :is="themeIcon" class="size-4" />
        </AppButton>
      </Tip>

      <DropdownMenuRoot v-if="props.authenticated">
        <DropdownMenuTrigger as-child>
          <AppButton variant="ghost" size="icon-sm" :aria-label="t('topbar.account')">
            <span class="grid size-5 place-items-center rounded-full bg-accent-soft font-mono text-2xs font-semibold text-accent">hh</span>
          </AppButton>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent
            :side-offset="6"
            align="end"
            class="z-50 min-w-44 rounded-panel border border-line bg-raise p-1 shadow-float data-[state=open]:animate-[hh-fade-in_120ms_ease-out]"
          >
            <div class="px-2 py-1.5">
              <p class="text-2xs text-faint">
                {{ t('topbar.signedIn') }}
              </p>
              <p class="truncate font-mono text-2xs text-muted">
                {{ props.panelUrl }}
              </p>
            </div>
            <DropdownMenuSeparator class="my-1 h-px bg-line" />
            <DropdownMenuItem
              class="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-xs text-muted outline-none data-[highlighted]:bg-hover data-[highlighted]:text-ink"
              @select="emit('signOut')"
            >
              <LogOut class="size-3.5" />
              {{ t('topbar.signOut') }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenuRoot>

      <Tip :label="t('topbar.commandPalette')">
        <AppButton variant="ghost" size="icon-sm" class="sm:hidden" :aria-label="t('topbar.commandPalette')" @click="emit('palette')">
          <Command class="size-4" />
        </AppButton>
      </Tip>

      <!-- Right-most: the unit every workspace-scoped page belongs to. -->
      <WorkspaceSwitcher />
    </div>
  </header>
</template>
