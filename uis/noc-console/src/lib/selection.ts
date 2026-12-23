import { createStoredId } from '@ui-shared/createStoredId'

/**
 * The workspace every scoped API call defaults to. It lives here rather than in `useWorkspaces` so
 * `lib/api.ts` can read it without a circular import.
 */
export const { id: selectedWorkspaceId, remember: rememberWorkspace } = createStoredId('noc.workspace')
