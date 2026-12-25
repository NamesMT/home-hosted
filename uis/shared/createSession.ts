import type { SessionView } from '@shared/contracts'
import { RequestError } from '@shared/api-client'
import { errorMessage } from '@shared/error-message'
import { readonly, ref } from 'vue'

export interface SessionClient {
  fetchSession: () => Promise<SessionView>
  login: (id: string, secret: string, code?: string) => Promise<SessionView>
  logout: () => Promise<unknown>
  setMySecret: (current: string | undefined, next: string) => Promise<unknown>
  disableAuth: () => Promise<unknown>
}

/** Session state for a whole UI. Callers destructure the result, so nothing here may rely on `this`. */
export function createSession(client: SessionClient) {
  const session = ref<SessionView | null>(null)
  const error = ref<string | null>(null)
  /** The id and secret were right, and the account also wants a code. */
  const needsCode = ref(false)

  async function refresh(): Promise<void> {
    try {
      session.value = await client.fetchSession()
    }
    catch {
      session.value = null
    }
  }

  async function login(id: string, secret: string, code?: string): Promise<boolean> {
    error.value = null
    try {
      session.value = await client.login(id, secret, needsCode.value ? code : undefined)
      needsCode.value = false
      return true
    }
    catch (caught) {
      const refusal = caught instanceof RequestError ? caught.code : undefined
      // Asking for the code is the next step, not a failure.
      if (refusal !== 'SECOND_STEP_REQUIRED')
        error.value = errorMessage(caught)
      if (refusal === 'SECOND_STEP_REQUIRED')
        needsCode.value = true
      return false
    }
  }

  /** Another account may not want one. */
  function forgetCode(): void {
    needsCode.value = false
  }

  async function logout(): Promise<void> {
    try {
      await client.logout()
    }
    finally {
      await refresh()
    }
  }

  /** Shows the login view at once after a 401, without asking the panel again. */
  function requireLogin(): void {
    const known = session.value
    session.value = {
      authenticated: false,
      authRequired: true,
      passwordSet: known?.passwordSet ?? true,
      apiTokenSet: known?.apiTokenSet ?? false,
      usingDefaultPassword: known?.usingDefaultPassword ?? false,
      // Omitted rather than `null`: absent unless the panel is still on its first-run password.
      ...(known?.defaultPassword === undefined ? {} : { defaultPassword: known.defaultPassword }),
      sessionTtlMs: known?.sessionTtlMs ?? 0,
    }
  }

  /** The panel's refusal, or `null` when it worked. */
  async function change(action: () => Promise<unknown>): Promise<string | null> {
    error.value = null
    try {
      await action()
      await refresh()
      return null
    }
    catch (caught) {
      return errorMessage(caught)
    }
  }

  return {
    session: readonly(session),
    error: readonly(error),
    needsCode: readonly(needsCode),
    refresh,
    login,
    forgetCode,
    logout,
    requireLogin,
    /** Replaces **this** account's secret, proving the current one. */
    setMySecret: (current: string | undefined, next: string) => change(() => client.setMySecret(current, next)),
    /** Turns the guard off. The accounts stay on disk. */
    disableAuth: () => change(() => client.disableAuth()),
  }
}
