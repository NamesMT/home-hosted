import type { RouteLocationNormalized } from 'vue-router'
import { onBeforeUnmount, onMounted, readonly, ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'

/**
 * Holds a page's unsaved edits against navigation: leaving the route (or switching the workspace in
 * its URL) waits on `leaving` until the page answers `stay()` or `leave()`, and closing or reloading
 * the tab gets the browser's own prompt while `dirty()` holds.
 *
 * Call it from a component the route renders (the page or anything inside it).
 */
export function useUnsavedGuard(dirty: () => boolean) {
  const leaving = ref(false)
  let answer: ((go: boolean) => void) | null = null

  function settle(go: boolean): void {
    leaving.value = false
    const pending = answer
    answer = null
    pending?.(go)
  }

  function ask(to: RouteLocationNormalized): boolean | Promise<boolean> {
    // A signed-out session is sent to the login page; holding that would strand the person.
    if (!dirty() || to.name === 'login')
      return true
    // A second click elsewhere replaces the question rather than stacking another.
    settle(false)
    leaving.value = true
    return new Promise<boolean>((resolve) => {
      answer = resolve
    })
  }

  onBeforeRouteLeave(to => ask(to))
  // `?section=` and other query edits stay on the same document; only a new path (another
  // workspace's page) discards the form.
  onBeforeRouteUpdate((to, from) => (to.path === from.path ? true : ask(to)))

  function onBeforeUnload(event: BeforeUnloadEvent): void {
    if (!dirty())
      return
    event.preventDefault()
    // Chromium before 119 still needs this set to prompt.
    event.returnValue = ''
  }

  onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
  onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', onBeforeUnload)
    settle(false)
  })

  return {
    /** A navigation is waiting on the person: show the unsaved-changes question. */
    leaving: readonly(leaving),
    stay: () => settle(false),
    leave: () => settle(true),
  }
}
