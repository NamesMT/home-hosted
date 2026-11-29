import { testPort } from './ports'

/** Kept for its call sites; every port now comes from the per-worker blocks in `ports.ts`. */
export function devPortAllocator(_from?: number, _to?: number): () => Promise<number> {
  return testPort
}
