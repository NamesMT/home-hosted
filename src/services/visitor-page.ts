/** The one page shell every page a visitor of a proxied name can meet uses. `body` and the titles are markup. */
export function visitorPage(title: string, heading: string, body: string, head = ''): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: light dark }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; font: 15px/1.6 system-ui, sans-serif }
  main { max-width: 34rem; padding: 2rem }
  h1 { font-size: 1.15rem; margin: 0 0 .75rem }
  p { margin: 0 0 .75rem }
  code { font-family: ui-monospace, monospace; font-size: .9em }
  footer { color: #888; font-size: .85em }
  form { display: grid; gap: .75rem; width: min(20rem, 80vw) }
  label { display: grid; gap: .25rem }
  input, button { font: inherit; padding: .5rem .65rem; border: 1px solid #8888; border-radius: .4rem }
  button { cursor: pointer }
  [role=alert] { color: #c33; margin: 0 }
  [hidden] { display: none }
</style>${head}</head>
<body><main>
  <h1>${heading}</h1>
${body}
</main></body></html>`
}

/** A page interpolates a hostname or an id from a possibly hand-edited config, so it is escaped. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
