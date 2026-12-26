import type { RestoreOptions } from '@shared/api-client'
import type { RestorePlan } from '@shared/contracts'
import { computed, ref } from 'vue'

const EVERYTHING = ''

/** Which one server of an archive to restore, or all of it. */
export function useRestoreServer(everythingLabel: () => string) {
  const archived = ref<NonNullable<RestorePlan['archivedServers']>>([])
  const server = ref(EVERYTHING)

  const key = ({ workspaceId, id }: { workspaceId: string, id: string }): string => `${workspaceId}/${id}`
  const serverOptions = computed(() => archived.value.length === 0
    ? []
    : [{ value: EVERYTHING, label: everythingLabel() }, ...archived.value.map(entry => ({ value: key(entry), label: key(entry) }))])
  const onlyServer = computed<Pick<RestoreOptions, 'server'>>(() => {
    const found = archived.value.find(entry => key(entry) === server.value)
    return found === undefined ? {} : { server: found }
  })

  /** A plan of the whole archive lists its servers; a one-server plan does not, and the list stays. */
  function seen(plan: RestorePlan | null): void {
    if (plan?.archivedServers !== undefined)
      archived.value = plan.archivedServers
  }

  /** Another archive has other servers. */
  function reset(): void {
    archived.value = []
    server.value = EVERYTHING
  }

  return { serverOptions, server, onlyServer, seen, reset }
}
