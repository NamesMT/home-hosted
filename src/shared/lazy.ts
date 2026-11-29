/**
 * A schema built the first time something uses it, typed as the schema itself. It is a zero-length
 * function on purpose: ArkType calls a zero-argument definition as a thunk, so `type({ a: lazySchema })`
 * receives the real node. Called with arguments it validates.
 */
let builds = 0

/** So a test can prove an import built none. */
export function lazyBuilds(): number {
  return builds
}

/**
 * Every lazy schema declared, exported or not, so a test can build them all: a definition error no
 * longer fails the import. One thunk per module-scope schema.
 */
const declared: Array<() => unknown> = []

export function lazySchemas(): ReadonlyArray<() => unknown> {
  return declared
}

export function lazy<T extends object>(build: () => T): T {
  let built: T | undefined
  const real = (): T => {
    if (built === undefined) {
      built = build()
      builds += 1
    }
    return built
  }
  declared.push(real)
  // Methods bound once to the real schema, so `this` inside ArkType is never the wrapper.
  const bound = new Map<PropertyKey, unknown>()

  return new Proxy((() => undefined) as unknown as T, {
    apply(_target, thisArg, args: unknown[]) {
      const schema = real()
      return args.length === 0 ? schema : Reflect.apply(schema as (...a: unknown[]) => unknown, thisArg, args)
    },
    get(_target, key) {
      // ArkType's thunk test reads `length`; the real schema's is not 0.
      if (key === 'length')
        return 0
      const schema = real()
      const value: unknown = Reflect.get(schema, key, schema)
      // A schema-valued property (`.in`, `.internal`) is returned as it is; a method is bound.
      if (typeof value !== 'function' || '~standard' in value)
        return value
      let method = bound.get(key)
      if (method === undefined) {
        method = (value as (...a: unknown[]) => unknown).bind(schema)
        bound.set(key, method)
      }
      return method
    },
    has: (_target, key) => Reflect.has(real(), key),
    getPrototypeOf: () => Reflect.getPrototypeOf(real()),
  })
}
