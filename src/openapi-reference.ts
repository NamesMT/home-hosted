/**
 * The browsable API reference at `/openapi/ui`: a route index rendered from `/openapi/spec.json`,
 * which works offline, enhanced with Scalar from the CDN when reachable. The index stays if the
 * import fails, so the page is never blank.
 */

/** The Scalar release the enhancement loads, pinned; re-check `/openapi/ui` when bumping. */
const SCALAR_VERSION = '1.76.0'

/** A string, not a template dependency: this route is outside both UIs, and `src/**` may not know their files. */
export function openApiReferencePage(specUrl: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>home-hosted — API reference</title>
    <style>
      body { margin: 0; }
      #fallback { color-scheme: light dark; --line: #d8dee9; --ink: #14202e; --muted: #5b6b80; --page: #fbfcfe; --code: #eef2f8; }
      @media (prefers-color-scheme: dark) { #fallback { --line: #263243; --ink: #e6edf7; --muted: #9fb0c6; --page: #0d131c; --code: #16202c; } }

      #fallback { min-height: 100vh; box-sizing: border-box; padding: 2rem 1.25rem 4rem; background: var(--page); color: var(--ink);
             font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
      #fallback > div { max-width: 60rem; margin: 0 auto; overflow-wrap: anywhere; }
      #fallback h1 { font-size: 1.35rem; margin: 0 0 .35rem; letter-spacing: -.01em; }
      #fallback p.lede { margin: 0 0 1.75rem; color: var(--muted); }
      #fallback a { color: inherit; }
      #fallback h2 { font-size: .8rem; text-transform: uppercase; letter-spacing: .07em; color: var(--muted);
           margin: 2rem 0 .6rem; }
      #fallback ul { list-style: none; margin: 0; padding: 0; }
      #fallback li { display: grid; grid-template-columns: 4.6rem minmax(0, 1fr); gap: .75rem; align-items: baseline;
           padding: .55rem .7rem; border: 1px solid var(--line); border-radius: .5rem; margin-bottom: .4rem; }
      #fallback .m { font: 600 .72rem/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .04em;
           padding: .3rem .4rem; border-radius: .3rem; text-align: center; background: var(--code); }
      #fallback .m[data-m="GET"] { color: #0a7d52; } #fallback .m[data-m="POST"] { color: #1f5fd0; }
      #fallback .m[data-m="PUT"], #fallback .m[data-m="PATCH"] { color: #8a5b00; } #fallback .m[data-m="DELETE"] { color: #b32020; }
      #fallback code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .86rem; }
      #fallback .summary { color: var(--muted); font-size: .87rem; }
      #fallback .error { padding: 1rem; border: 1px solid var(--line); border-radius: .5rem; color: var(--muted); }
      #fallback footer { margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid var(--line);
               color: var(--muted); font-size: .85rem; }
      @media (max-width: 30rem) { #fallback li { grid-template-columns: 4rem minmax(0, 1fr); } #fallback { padding: 1.25rem 1rem 3rem; } }
    </style>
  </head>
  <body>
    <div id="app"></div>
    <main id="fallback">
      <div>
        <h1>home-hosted API</h1>
        <p class="lede">Public routes and methods. Use your panel session or send
          <code>Authorization: Bearer &lt;id&gt;:&lt;secret&gt;</code> for account access.</p>
        <div id="index" data-fallback="index"><p class="error">Loading the route index…</p></div>
        <footer><a href="${specUrl}">Download the OpenAPI document</a></footer>
      </div>
    </main>
    <script type="module">
      const specUrl = ${JSON.stringify(specUrl)}
      const fallback = document.getElementById('fallback')
      const index = document.getElementById('index')

      /**
       * The index, from the spec, with nothing but \`fetch\`. This is the page's real content: it is what a
       * person on an air-gapped box sees, and what the browser below replaces only if the CDN answers.
       */
      async function renderIndex() {
        let spec
        try {
          const response = await fetch(specUrl, { headers: { accept: 'application/json' } })
          if (!response.ok) throw new Error(String(response.status))
          spec = await response.json()
        } catch (error) {
          index.dataset.fallback = 'error'
          index.innerHTML = '<p class="error">The OpenAPI document could not be read (' +
            escapeHtml(error && error.message ? error.message : error) + ').</p>'
          return
        }

        const tags = (spec.tags || []).map(tag => tag.name)
        const groups = new Map(tags.map(name => [name, []]))
        for (const [path, operations] of Object.entries(spec.paths || {})) {
          for (const [method, operation] of Object.entries(operations || {})) {
            const name = (operation.tags && operation.tags[0]) || 'other'
            if (!groups.has(name)) groups.set(name, [])
            groups.get(name).push({ path, method: method.toUpperCase(), summary: operation.summary || '' })
          }
        }

        let html = ''
        for (const [tag, rows] of groups) {
          if (rows.length === 0) continue
          html += '<h2>' + escapeHtml(tag) + '</h2><ul>'
          for (const row of rows.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method)))
            html += '<li><span class="m" data-m="' + row.method + '">' + row.method + '</span><span><code>' +
              escapeHtml(row.path) + '</code><br><span class="summary">' + escapeHtml(row.summary) + '</span></span></li>'
          html += '</ul>'
        }
        index.dataset.fallback = 'rendered'
        index.innerHTML = html || '<p class="error">The OpenAPI document lists no operations.</p>'
        return spec
      }

      function escapeHtml(value) {
        return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
      }

      // Mount Scalar independently so its layout never inherits the index's width or list styles.
      const spec = await renderIndex()
      if (spec) {
        try {
          const { createApiReference } = await import('https://cdn.jsdelivr.net/npm/@scalar/api-reference@${SCALAR_VERSION}/esm.js')
          createApiReference('#app', {
            _integration: 'hono',
            content: spec,
            theme: 'deepSpace',
            showDeveloperTools: 'never',
            agent: { disabled: true },
          })
          fallback.remove()
        } catch {
          // The offline index remains usable if the import or initialization fails.
          document.getElementById('app')?.remove()
        }
      }
    </script>
  </body>
</html>`
}
