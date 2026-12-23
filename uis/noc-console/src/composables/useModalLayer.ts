import { onScopeDispose, ref, watch } from 'vue'

/**
 * One place that knows a modal overlay is open, and which one is on top.
 * The shell owns the one window listener: Escape asks for the topmost layer (`closeTopModal`) and
 * every other shortcut is refused while one is up (`modalOpen`).
 */

interface Layer {
  close: () => void
}

/** Registration order; the last entry is the topmost overlay. */
const layers: Layer[] = []

/** A reactive depth, so the shell's refusal to route shortcuts re-renders with the stack. */
export const modalDepth = ref(0)

function sync(): void {
  modalDepth.value = layers.length
}

/** True while any overlay is open: the shell must not act on a page behind one. */
export function modalOpen(): boolean {
  return layers.length > 0
}

/**
 * Closes the topmost overlay. Returns true when something was closed, so the caller knows Escape
 * was consumed by a dialog rather than by the page.
 */
export function closeTopModal(): boolean {
  const top = layers[layers.length - 1]
  if (top === undefined)
    return false
  top.close()
  return true
}

/**
 * What Escape does: close one layer per press. The topmost modal goes first; only with none open
 * does `fallback` run (the drawer).
 */
export function closeTopLayer(fallback: () => void): void {
  if (!closeTopModal())
    fallback()
}

/**
 * Registers `close` for as long as `isOpen` is true. Call it once in setup: the layer follows the
 * state itself, so any way of closing the dialog unregisters it, and `onScopeDispose` covers the
 * component going away while still open.
 */
export function useModalLayer(isOpen: () => boolean, close: () => void): void {
  const layer: Layer = { close }
  let registered = false

  function register(): void {
    if (registered)
      return
    registered = true
    layers.push(layer)
    sync()
  }

  function unregister(): void {
    if (!registered)
      return
    registered = false
    const at = layers.indexOf(layer)
    if (at !== -1)
      layers.splice(at, 1)
    sync()
  }

  watch(isOpen, (open) => {
    if (open)
      register()
    else
      unregister()
  }, { immediate: true })

  onScopeDispose(unregister)
}
