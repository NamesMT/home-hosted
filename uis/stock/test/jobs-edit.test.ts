// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

const sent: Array<{ method: string, url: string, body: Record<string, unknown> | null, workspace: string | null }> = []

const JOB = {
  id: 'nightly-backup',
  label: 'Nightly backup',
  enabled: false,
  command: './scripts/backup.sh',
  args: ['--full', '--keep=14'],
  schedule: '0 3 * * *',
  running: false,
  cwd: '/srv/app',
  timeoutSeconds: 900,
  catchUp: false,
  secretEnv: ['BACKUP_TOKEN'],
  secretEnvSet: ['BACKUP_TOKEN'],
  // Pinned to the mocked tick below: the next run in three hours.
  nextRunAt: 1_700_000_000_000 + 3 * 3_600_000,
  last: { runId: 'r1', outcome: 'failed', exitCode: null, signal: 'SIGKILL', startedAt: 1, endedAt: 2_001, durationMs: 2000 },
}

vi.mock('@/lib/api', async (importOriginal) => {
  // Spread the real module: a plain object has no module namespace, which Vue's ref-unwrapping rejects.
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    listJobs: async () => ({ jobs: [JOB] }),
    updateJob: async (id: string, patch: Record<string, unknown>, workspace: string | null) => {
      sent.push({ method: 'PATCH', url: `/api/jobs/${id}`, body: patch, workspace })
      return { job: JOB }
    },
    createJob: async (input: Record<string, unknown>, workspace: string | null) => {
      sent.push({ method: 'POST', url: '/api/jobs', body: input, workspace })
      return { job: JOB }
    },
    runJob: async (id: string, workspace: string | null) => {
      sent.push({ method: 'POST', url: `/api/jobs/${id}/run`, body: null, workspace })
      return { runId: 'r2' }
    },
  }
})

vi.mock('@/composables/useControlPlane', () => ({
  // The live state frame's jobs slice, for the workspace in the URL only.
  useControlPlane: () => ({ now: { value: 1_700_000_000_000 }, workspaceById: (id: string) => (id === 'staging' ? { jobs: [JOB] } : undefined) }),
}))

/** The trigger is in the wrapper; the sheet it opens is portalled to `document.body`. */
async function openEdit(wrapper: Awaited<ReturnType<typeof mountJobs>>): Promise<void> {
  const trigger = wrapper.findAll('button').find(node => node.text() === 'Edit')
  if (!trigger)
    throw new Error('the row has no edit control')
  await trigger.trigger('click')
  await wrapper.vm.$nextTick()
}

async function mountJobs() {
  const View = (await import('../src/views/JobsView.vue')).default
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/w/:workspaceId/jobs', component: { template: '<div />' } }],
  })
  await router.push('/w/staging/jobs')
  await router.isReady()
  return mount(View, { global: { plugins: [router] } })
}

/** `Modal` portals its content to `document.body`, so `wrapper.findAll` cannot see it. */
function inBody<T extends Element>(selector: string): T[] {
  return [...document.body.querySelectorAll<T>(selector)]
}

function bodyButton(label: string): HTMLButtonElement | undefined {
  return inBody<HTMLButtonElement>('button').find(node => node.textContent?.trim() === label)
}

/** `<label for>` and `<input id>` are siblings, so the lookup goes through `for`. */
function field(label: string): HTMLInputElement {
  const node = inBody<HTMLLabelElement>('label').find(entry => entry.textContent?.trim() === label)
  const id = node?.htmlFor
  const input = id === undefined || id === '' ? undefined : document.getElementById(id)
  if (!(input instanceof HTMLInputElement))
    throw new Error(`no field labelled “${label}”`)
  return input
}

describe('the Jobs page edits a job', () => {
  it('opens the sheet on the stored job, with every field filled from it', async () => {
    sent.length = 0
    const wrapper = await mountJobs()
    await wrapper.vm.$nextTick()

    await openEdit(wrapper)

    expect(field('Job id').value).toBe('nightly-backup')
    expect(field('Command').value).toBe('./scripts/backup.sh')
    expect(field('Schedule').value).toBe('0 3 * * *')
    expect(field('Working directory').value).toBe('/srv/app')
    expect(field('Timeout (s)').value).toBe('900')
    // The args box takes several lines, one argument each.
    expect(inBody<HTMLTextAreaElement>('textarea')[0]!.value).toBe('--full\n--keep=14')
    wrapper.unmount()
  })

  it('cannot edit the id, which names the log, the history and the secrets', async () => {
    sent.length = 0
    const wrapper = await mountJobs()
    await wrapper.vm.$nextTick()

    await openEdit(wrapper)

    expect(field('Job id').disabled, 'the id box is disabled in edit mode').toBe(true)
    wrapper.unmount()
  })

  it('sends a patch without an id, and with the values the person saw', async () => {
    sent.length = 0
    const wrapper = await mountJobs()
    await wrapper.vm.$nextTick()

    await openEdit(wrapper)

    const schedule = field('Schedule')
    schedule.value = '30 4 * * *'
    schedule.dispatchEvent(new Event('input'))
    await wrapper.vm.$nextTick()

    const save = bodyButton('Save')
    expect(save, 'the sheet offers Save in edit mode').toBeDefined()
    save!.click()
    await wrapper.vm.$nextTick()
    await new Promise(resolve => setTimeout(resolve, 0))

    const patch = sent.find(entry => entry.method === 'PATCH')
    expect(patch, 'the save reached the API').toBeDefined()
    expect(patch!.url).toBe('/api/jobs/nightly-backup')
    expect(patch!.body).not.toHaveProperty('id')
    expect(patch!.body).toMatchObject({
      schedule: '30 4 * * *',
      command: './scripts/backup.sh',
      args: ['--full', '--keep=14'],
      cwd: '/srv/app',
      timeoutSeconds: 900,
      // The patch is whole-field, so untouched fields travel with the values the form showed.
      enabled: false,
      catchUp: false,
    })
    expect(patch!.workspace, 'the job of this workspace, not the default one').toBe('staging')
    wrapper.unmount()
  })

  it('can submit the create sheet once its required fields are filled', async () => {
    sent.length = 0
    const wrapper = await mountJobs()
    await wrapper.vm.$nextTick()

    const create = wrapper.findAll('button').find(node => node.text() === 'New job')
    expect(create, 'the page offers a create action').toBeDefined()
    await create!.trigger('click')
    await wrapper.vm.$nextTick()

    const submit = (): HTMLButtonElement | undefined => inBody<HTMLButtonElement>('button').find(node => node.textContent?.trim() === 'Create job')
    expect(submit()?.disabled, 'an empty create sheet must not submit').toBe(true)

    field('Job id').value = 'nightly-backup'
    field('Job id').dispatchEvent(new Event('input'))
    field('Command').value = '/bin/echo'
    field('Command').dispatchEvent(new Event('input'))
    await wrapper.vm.$nextTick()
    expect(submit()?.disabled, 'a manual job needs no schedule').toBe(false)

    field('Schedule').value = '0 3 * * *'
    field('Schedule').dispatchEvent(new Event('input'))
    await wrapper.vm.$nextTick()

    expect(submit()?.getAttribute('aria-busy'), 'a filled sheet must not render as loading').toBeNull()
    expect(submit()?.disabled, 'a filled create sheet must submit').toBe(false)
    wrapper.unmount()
  })

  it('shows a run killed by a signal as a failure, and counts down to the next', async () => {
    const wrapper = await mountJobs()
    await wrapper.vm.$nextTick()
    const cells = wrapper.findAll('tbody tr')[0]?.findAll('td') ?? []
    const badge = cells[3]?.find('span span')
    expect(badge?.text()).toBe('failed')
    expect(badge?.classes().join(' '), 'a null exit code is not neutral').toMatch(/danger/)
    // Disabled: no next run, whatever the panel computed.
    // The cell's own value, past the label a phone shows in place of the column header.
    expect(cells[2]?.text().split('·').at(-1)?.trim()).toBe('—')
    wrapper.unmount()
  })

  it('runs the job of the workspace in the URL', async () => {
    sent.length = 0
    const wrapper = await mountJobs()
    await wrapper.vm.$nextTick()
    await wrapper.findAll('button').find(node => node.text() === 'Run now')!.trigger('click')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(sent.find(entry => entry.url.endsWith('/run'))?.workspace).toBe('staging')
    wrapper.unmount()
  })

  it('names a schedule that does not parse as it is typed, and will not save it', async () => {
    const wrapper = await mountJobs()
    await wrapper.vm.$nextTick()
    await openEdit(wrapper)
    const schedule = field('Schedule')
    schedule.value = '0 99 * * *'
    schedule.dispatchEvent(new Event('input'))
    await wrapper.vm.$nextTick()
    expect(document.body.textContent, 'the parse error is shown as it is typed').toMatch(/hour/)
    expect(bodyButton('Save')?.disabled).toBe(true)
    wrapper.unmount()
  })
})
