import { ref } from 'vue'

/** An id kept per browser, such as the selected workspace. Without storage it lasts until a reload. */
export function createStoredId(key: string) {
  function read(): string | null {
    try {
      return localStorage.getItem(key)
    }
    catch {
      return null
    }
  }

  const id = ref<string | null>(read())

  function remember(next: string | null): void {
    id.value = next
    try {
      if (next === null)
        localStorage.removeItem(key)
      else localStorage.setItem(key, next)
    }
    catch {
      // Storage is disabled or full.
    }
  }

  return { id, remember }
}
