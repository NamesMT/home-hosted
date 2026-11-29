import type { ConsolaInstance } from 'consola'
import { createConsola, LogLevels } from 'consola'
import { isDevelopment } from 'std-env'

/** Logs `debug` in development mode; for `NODE_DEBUG`-style tracing use the `debug` package. */
export const logger: ConsolaInstance = createConsola(
  {
    level: isDevelopment ? LogLevels.debug : undefined,
  },
)
