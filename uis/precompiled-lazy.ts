/**
 * What a UI build uses for `#src/shared/lazy`: it precompiles every schema, so there is nothing to put off,
 * and the precompiler reads only a helper this plain.
 */
export const lazy = <T extends object>(build: () => T): T => build()
