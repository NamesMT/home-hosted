// @vitest-environment happy-dom
import type { ServerConfig } from '@shared/contracts'
import { serverSchema } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import LifecycleFields from '@/components/server/LifecycleFields.vue'

/**
 * Clearing a number box means "leave it as it was", not "use the smallest value the schema allows".
 * Writing 0 into `graceMs` sets a zero-millisecond SIGTERM grace, so the process is killed outright.
 */
function mountFields() {
  // The schema fills every required field, so the fixture cannot drift from the contract.
  const config = serverSchema({ id: 'api', command: 'node' }) as ServerConfig
  const restart = ref(config.restart)
  const health = ref(config.health)
  const stop = ref(config.stop)
  const wrapper = mount(LifecycleFields, {
    props: { restart: restart.value, health: health.value, stop: stop.value },
  })
  return { wrapper, stop }
}

describe('lifecycle fields', () => {
  it('keeps the grace period when its box is cleared, rather than writing a zero grace', async () => {
    const { wrapper, stop } = mountFields()
    expect(stop.value.graceMs).toBeGreaterThan(0)
    // The stop grace is the last numeric box the component renders.
    const grace = wrapper.findAll('input[type="number"]').at(-1)!
    await grace.setValue('')
    await grace.trigger('change')
    expect(stop.value.graceMs).toBeGreaterThan(0)
  })
})
