import { createSession } from '@ui-shared/createSession'
import * as api from '@/lib/api'

const shared = createSession({
  fetchSession: () => api.fetchSession(),
  login: (id, secret, code) => api.login(id, secret, code),
  logout: () => api.logout(),
  setMySecret: (current, next) => api.setMySecret(current, next),
  disableAuth: () => api.disableAuth(),
})

export const useSession = () => shared
