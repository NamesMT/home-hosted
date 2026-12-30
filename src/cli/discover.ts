import { defineCommand } from 'citty'
import { printJson } from '#src/cli/io'
import { discoverPanels } from '#src/helpers/discovery'

export const discoverCommand = defineCommand({
  meta: { name: 'discover' },
  args: { json: { type: 'boolean' } },
  async run() {
    printJson({ panels: await discoverPanels() })
  },
})
