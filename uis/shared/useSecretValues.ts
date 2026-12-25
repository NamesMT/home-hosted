import { errorMessage } from '@shared/error-message'
import { computed, reactive, ref, watch } from 'vue'

export interface SecretValuesSource {
  /** The names in the **live form draft**, so a box appears as its name is typed. */
  declared: () => string[]
  /** The names the **stored** entry declares. The route refuses a value for any other. */
  savedDeclared: () => string[]
  /** The names that have a value. The panel never sends the values. */
  setNames: () => string[]
  /** Nothing can take a value yet: the entry itself is not stored. */
  blocked?: () => boolean
  write: (body: { set?: Record<string, string>, unset?: string[] }) => Promise<unknown>
  /** The process the entry runs as, `null` when none does. A job leaves it out: it reads its secrets at each run. */
  pid?: () => number | null
  changed: () => void
}

/**
 * The boxes that set or clear an entry's secret values. A value is only ever written: a box starts
 * blank, a blank box means "leave it alone", and it is blanked again once its value is stored.
 */
export function useSecretValues(source: SecretValuesSource) {
  const drafts = reactive<Record<string, string>>({})
  const busy = ref<string | null>(null)
  const error = ref<string | null>(null)
  /** The last write that worked, for the caller to word. */
  const done = ref<{ action: 'saved' | 'removed', name: string } | null>(null)

  /** The process that ran while `done` was written; it keeps its old values until another one starts. */
  const stalePid = ref<number | null>(null)
  const needsRestart = computed(() => done.value !== null && stalePid.value !== null && source.pid?.() === stalePid.value)

  const saved = computed(() => new Set(source.savedDeclared()))
  const isSet = computed(() => new Set(source.setNames()))
  const unsaved = (name: string): boolean => !saved.value.has(name)
  /** This name cannot take a value now. */
  const inert = (name: string): boolean => source.blocked?.() === true || unsaved(name)

  watch(source.declared, (names) => {
    for (const name of names) {
      if (drafts[name] === undefined)
        drafts[name] = ''
    }
    for (const name of Object.keys(drafts)) {
      if (!names.includes(name))
        delete drafts[name]
    }
  }, { immediate: true })

  async function change(name: string, action: 'saved' | 'removed', write: () => Promise<unknown>): Promise<void> {
    busy.value = name
    error.value = null
    done.value = null
    try {
      await write()
      if (action === 'saved')
        drafts[name] = ''
      stalePid.value = source.pid?.() ?? null
      done.value = { action, name }
      source.changed()
    }
    catch (caught) {
      error.value = errorMessage(caught)
    }
    finally {
      busy.value = null
    }
  }

  async function save(name: string): Promise<void> {
    const value = drafts[name] ?? ''
    // `inert` too: Enter submits a box whose button is disabled.
    if (value.length === 0 || inert(name))
      return
    await change(name, 'saved', () => source.write({ set: { [name]: value } }))
  }

  const remove = (name: string): Promise<void> => change(name, 'removed', () => source.write({ unset: [name] }))

  /** Values the form moved here out of plain `env`: stored by the form's own Save, not by a button each. */
  const moved = new Set<string>()

  /** Puts a moved value in its box. The box itself stays shut until the name is saved. */
  function take(name: string, value: string): void {
    drafts[name] = value
    moved.add(name)
  }

  /** Stores what was moved, once the saved entry declares it. False when the panel refused; `error` says why. */
  async function storeMoved(): Promise<boolean> {
    const set = Object.fromEntries([...moved].filter(name => (drafts[name] ?? '').length > 0).map(name => [name, drafts[name]!]))
    if (Object.keys(set).length === 0)
      return true
    error.value = null
    try {
      await source.write({ set })
    }
    catch (caught) {
      error.value = errorMessage(caught)
      return false
    }
    for (const name of Object.keys(set))
      drafts[name] = ''
    moved.clear()
    return true
  }

  return { drafts, busy, error, done, needsRestart, isSet, unsaved, inert, save, remove, take, storeMoved }
}
