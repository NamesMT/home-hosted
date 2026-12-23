import { onScopeDispose, shallowReactive } from 'vue'

export type KeyHandler = (key: string, event: KeyboardEvent) => boolean

const handlers: KeyHandler[] = []

/**
 * A view registers a handler for single-key actions (`j`, `s`, `x`, ...). The
 * most recently registered handler gets first refusal, so a focused pane wins
 * over the shell defaults.
 */
export function useKeyHandler(handler: KeyHandler): void {
  handlers.push(handler)
  onScopeDispose(() => {
    const index = handlers.indexOf(handler)
    if (index !== -1)
      handlers.splice(index, 1)
  })
}

/** One shortcut a view can perform, as the status bar should word it. */
export interface KeyHint {
  /** The keys, as the bar draws them (`['j', 'k']` or `['g', 's']`). */
  keys: string[]
  /** What they do, in the console's lowercase voice. */
  label: string
}

/**
 * Reactive, so the status bar follows a **mount**: `route.fullPath` changes *before* the incoming
 * view mounts, so a computed keyed on it would show the previous page's keys.
 */
const hints = shallowReactive<KeyHint[][]>([])

/**
 * A view's own shortcuts, registered beside its handler so the two cannot drift: `useKeyHandler`
 * gets the behaviour and this gets the words.
 */
export function useKeyHints(viewHints: KeyHint[]): void {
  hints.push(viewHints)
  onScopeDispose(() => {
    const index = hints.indexOf(viewHints)
    if (index !== -1)
      hints.splice(index, 1)
  })
}

/** The shortcuts the mounted views can perform, in registration order. */
export function currentKeyHints(): KeyHint[] {
  return hints.flat()
}

export function runKeyHandlers(key: string, event: KeyboardEvent): boolean {
  for (let index = handlers.length - 1; index >= 0; index -= 1) {
    const handler = handlers[index]
    if (handler?.(key, event))
      return true
  }
  return false
}

/** True when a bare letter would be text rather than a shortcut. */
export function isTyping(event: KeyboardEvent): boolean {
  const target = event.target
  if (!(target instanceof HTMLElement))
    return false
  if (target.isContentEditable)
    return true
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT'
}
