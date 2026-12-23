import { createApp } from 'vue'
import App from './App.vue'
import { initLocale } from './i18n'
import { router } from './router'
import './styles.css'

/**
 * The chosen language's catalog is a lazy chunk, so it lands before mount, or a reload would flash
 * English. The mount sits in `finally` because English is bundled: no failure here may leave a
 * blank page.
 */
void initLocale()
  .catch(() => {
    // Already handled in `initLocale`; a second guard, so a missing chunk can never blank the page.
  })
  .finally(() => {
    createApp(App).use(router).mount('#app')
  })
