import type { TwoStepSetup } from '@shared/contracts'
import { confirmTwoStep, endTwoStep, startTwoStep } from '@shared/api-client'
import { errorMessage } from '@shared/error-message'
import { encode } from 'uqr'
import { computed, onScopeDispose, ref } from 'vue'

/** The dark squares of a QR code as one SVG path, and the side of its square view box. */
export function qrPath(text: string): { size: number, path: string } {
  const { size, data } = encode(text, { border: 2 })
  return { size, path: data.flatMap((row, y) => row.flatMap((dark, x) => dark ? [`M${x} ${y}h1v1h-1z`] : [])).join('') }
}

/** Switching two-step sign-in of the signed-in account on (secret → QR code → first code → recovery codes) or off. */
export function useTwoStep(refreshSession: () => Promise<void>) {
  const secret = ref('')
  const code = ref('')
  const setup = ref<TwoStepSetup | null>(null)
  const recoveryCodes = ref<string[]>([])
  const busy = ref(false)
  const error = ref<string | null>(null)

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy.value)
      return
    busy.value = true
    error.value = null
    try {
      await action()
    }
    catch (caught) {
      error.value = errorMessage(caught)
    }
    finally {
      busy.value = false
    }
  }

  function clear(): void {
    secret.value = ''
    code.value = ''
    setup.value = null
    recoveryCodes.value = []
    error.value = null
  }
  /** The session is read again only once the codes are put away: a failed read must not hide what is shown once. */
  function forget(): void {
    const shown = recoveryCodes.value.length > 0
    clear()
    if (shown)
      void refreshSession()
  }
  onScopeDispose(forget)

  return {
    secret,
    code,
    setup,
    qr: computed(() => setup.value === null ? null : qrPath(setup.value.uri)),
    recoveryCodes,
    busy,
    error,
    /** Leaves the set-up, or puts the shown recovery codes away. */
    forget,
    start: () => run(async () => {
      setup.value = await startTwoStep(secret.value)
      secret.value = ''
    }),
    confirm: () => run(async () => {
      const answer = await confirmTwoStep(code.value)
      clear()
      recoveryCodes.value = answer.recoveryCodes
    }),
    end: () => run(async () => {
      await endTwoStep(secret.value, code.value)
      clear()
      await refreshSession()
    }),
  }
}
