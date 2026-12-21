#!/usr/bin/env node
/**
 * Drive the built panel in a real browser and fail on layout and behaviour defects a happy-dom unit
 * test cannot see (it has no layout and paints no backgrounds).
 *
 * Runs `dist/cli.js` on a scratch home with Chromium, and walks every route of the served UI (stock or
 * noc-console, read from the panel's `ui.json`) at 1280x800 and 390x844.
 *
 *   pnpm run smoke                       # boot a panel, walk every route, report
 *   pnpm run smoke -- --keep             # leave it running, for a look
 *   HHOSTED_SMOKE_URL=http://… pnpm run smoke   # against an instance already up
 *
 * To check the console: `home-hosted ui-switch --file uis/dist/home-hosted-ui-noc-console.zip` against
 * the instance first (`node scripts/build-uis.mjs noc-console --zip` makes the zip).
 *
 * Not part of `pnpm run check` (it needs `pnpm exec playwright install chromium`). Run it before a
 * release and when touching `uis/`.
 *
 * Per route it asserts: the page rendered at the route asked for, with that route's heading; no
 * uncaught exception, console error or failed same-origin request; no sideways document scroll; no
 * control covered by another element (hit-test) or by a background paint (pixel comparison, since
 * `elementFromPoint` ignores backgrounds); placeholders fit their inputs; every control has a name.
 */
import { spawn } from 'node:child_process'
// @ts-check
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import pngjs from 'pngjs'

const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))

const args = process.argv.slice(2)
const keep = args.includes('--keep')
const explicitUrl = process.env.HHOSTED_SMOKE_URL ?? null
const PORT = Number(process.env.HHOSTED_SMOKE_PORT ?? 6979)

/** The signed-in routes each UI must draw. The two UIs do not share a route table. */
const UIS = {
  /**
   * Must match `uis/stock/src/router.ts`: an undeclared path is caught by the catch-all and renders
   * Global Overview with a 200, so a wrong entry silently tests the wrong page.
   */
  'stock': [
    ['/global/overview', 'Global Overview'],
    ['/global/settings', 'Global settings'],
    // `workspacePath(id, 'overview')` is `/w/<id>` — the overview has no suffix of its own.
    ['/w/default', 'Overview'],
    ['/w/default/servers', 'Servers'],
    ['/w/default/jobs', 'Jobs'],
    ['/w/default/logs', 'Logs'],
    ['/w/default/settings', 'Workspace settings'],
    ['/proxy', 'Reverse Proxy'],
  ],
  'noc-console': [
    ['/global/overview', 'Global Overview'],
    ['/global/settings', 'Global settings'],
    ['/w/default/servers', 'Servers'],
    ['/w/default/jobs', 'Jobs'],
    ['/w/default/logs', 'Logs'],
    ['/w/default/settings', 'Workspace settings'],
    ['/proxy', 'Reverse Proxy'],
  ],
}

/** Which UI the panel under test is serving: `HHOSTED_SMOKE_URL` may have either installed. */
async function servedUi(page, base) {
  const status = await page.request.get(`${base}/api/settings`)
  if (!status.ok()) {
    // Not a silent fallback: walking the wrong route table would be a false pass.
    fail('ui', `GET /api/settings answered ${status.status()}, so the served UI is unknown`)
    return 'stock'
  }
  const body = await status.json().catch(() => null)
  const ui = body?.ui
  // `custom: false` is stock, and its `meta` is null (no `ui.json` to read).
  if (ui?.custom !== true)
    return 'stock'
  const name = ui?.meta?.name
  if (typeof name === 'string' && name in UIS)
    return name
  // A third-party UI has no route table here; walk stock's as a best guess and say so.
  const label = typeof name === 'string' && name.length > 0 ? `"${name}"` : 'an unnamed UI'
  process.stdout.write(`[smoke] ${label} is not one of the UIs this script knows — walking stock's routes as a smoke, not as a check of ${label}\n`)
  return 'stock'
}

const failures = []
function fail(where, message) {
  failures.push(`${where}: ${message}`)
}

/** Chromium, or a message that says what to do: the browser binary is not an install-time dependency. */
async function launchChromium() {
  let playwright
  try {
    playwright = await import('playwright')
  }
  catch {
    throw new Error('`pnpm exec playwright install chromium` is needed — the browser binary is not part of `pnpm install`')
  }
  try {
    return await playwright.chromium.launch()
  }
  catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error)
    throw new Error(`Chromium would not start: ${detail}\n  run: pnpm exec playwright install chromium`)
  }
}

/** Start the built panel on a scratch home and return what it takes to sign in. */
async function startPanel() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-smoke-'))
  const cli = path.join(root, 'dist', 'cli.js')
  if (!fs.existsSync(cli))
    throw new Error(`${path.relative(root, cli)} is missing — run \`pnpm run build\` first`)

  const secret = process.env.HHOSTED_SMOKE_SECRET ?? 'smoke-secret-12'

  const run = (argv, env = {}) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, '--home', home, ...argv], {
      cwd: root,
      env: { ...process.env, HHOSTED_HOME: home, ...env },
    })
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    child.stderr.on('data', (chunk) => {
      out += chunk
    })
    child.on('error', reject)
    child.on('exit', code => (code === 0 ? resolve(out) : reject(new Error(out || `exited ${code}`))))
  })

  // `HHOSTED_SECRET` chooses the secret; without it `account create` generates a random one.
  await run(['account', 'create', 'smoke', '--scope', 'read,lifecycle,config,proxy,admin'], { HHOSTED_SECRET: secret })
    .catch(async (error) => {
      throw new Error(`could not seed the smoke account: ${error.message.split('\n')[0]}`)
    })

  const up = await run(['up', '--port', String(PORT)])
    .catch((error) => {
      throw new Error(`the panel did not start: ${error.message}`)
    })
  void up

  return { home, user: 'smoke', secret, stop: () => run(['down']).catch(() => {}) }
}

/**
 * A placeholder that does not fit its own input. A `placeholder` is not `overflow: hidden`, so only
 * `measureText` at the input's computed font sees it.
 *
 * Separate from `inspectPage` because it is the only check worth running with a modal open.
 */
async function placeholderOverflow(page) {
  return page.evaluate(() => {
    const overflowing = []
    for (const input of document.querySelectorAll('input[placeholder]')) {
      const cs = getComputedStyle(input)
      if (cs.visibility === 'hidden' || cs.display === 'none' || input.clientWidth === 0)
        continue
      const context = document.createElement('canvas').getContext('2d')
      if (context === null)
        continue
      context.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
      const needed = context.measureText(input.placeholder).width
      // A little slack: sub-pixel rounding differs per platform and a 1 px miss is not a defect.
      if (needed > input.clientWidth + 2)
        overflowing.push(`"${input.placeholder.slice(0, 40)}" needs ${Math.round(needed)}px in ${input.clientWidth}px`)
    }
    return overflowing.map(entry => `placeholder does not fit its input: ${entry}`)
  })
}

/**
 * Every visible control must have an accessible name, as rendered. The source-level check
 * (`test/shared/ui-accessible-name.test.ts`) cannot see a dangling `aria-labelledby` or an empty
 * bound `aria-label`.
 */
async function namelessControls(page) {
  return page.evaluate(() => {
    const nameless = []
    for (const element of document.querySelectorAll('button, a[href], input, select, textarea')) {
      if (element.closest('[aria-hidden="true"]'))
        continue
      const style = getComputedStyle(element)
      if (style.visibility === 'hidden' || style.display === 'none' || element.getClientRects().length === 0)
        continue
      // A disabled control is still announced, so it is still checked.
      const byId = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim()
      const name = [
        (element.getAttribute('aria-label') ?? '').trim(),
        byId,
        (element.textContent ?? '').trim(),
        (element.getAttribute('title') ?? '').trim(),
        (element.closest('label')?.textContent ?? '').trim(),
        element.id ? (document.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent ?? '').trim() : '',
      ].find(candidate => candidate.length > 0)
      if (name === undefined) {
        const tag = element.tagName.toLowerCase()
        const hint = element.className ? `.${String(element.className).split(' ')[0]}` : ''
        nameless.push(`${tag}${hint} has no accessible name, so a screen reader announces only "${tag}"`)
      }
    }
    return nameless
  })
}

async function inspectPage(page) {
  return page.evaluate(() => {
    const problems = []

    // The mobile blow-out: something inside is wider than the frame.
    const doc = document.documentElement
    if (doc.scrollWidth > doc.clientWidth + 1)
      problems.push(`the document scrolls sideways (${doc.scrollWidth} > ${doc.clientWidth})`)

    const covered = []
    for (const control of document.querySelectorAll('button, a[href], input, select, textarea')) {
      const box = control.getBoundingClientRect()
      if (box.width === 0 || box.height === 0)
        continue
      const cs = getComputedStyle(control)
      if (cs.visibility === 'hidden' || cs.display === 'none')
        continue
      // Only what is actually on screen, and only when the centre is not the element itself.
      const x = box.left + box.width / 2
      const y = box.top + box.height / 2
      if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight)
        continue
      const hit = document.elementFromPoint(x, y)
      if (hit === null || hit === control || control.contains(hit) || hit.contains(control))
        continue
      // A label pointing at its own input is not a cover.
      if (hit.tagName === 'LABEL' && hit.htmlFor === control.id)
        continue
      // A sticky/fixed bar over a control at the fold is the layout working. Re-ask with the control
      // scrolled to the middle: a sticky bar cannot follow it there.
      control.scrollIntoView({ block: 'center', inline: 'center' })
      const again = control.getBoundingClientRect()
      const rehit = document.elementFromPoint(again.left + again.width / 2, again.top + again.height / 2)
      if (rehit === null || rehit === control || control.contains(rehit) || rehit.contains(control))
        continue
      covered.push(`${control.tagName.toLowerCase()}"${(control.textContent ?? '').trim().slice(0, 24)}" under <${rehit.tagName.toLowerCase()} class="${(rehit.className ?? '').toString().slice(0, 40)}">`)
    }
    if (covered.length > 0)
      problems.push(`controls painted over: ${covered.slice(0, 4).join('; ')}`)

    // A page with no heading did not finish rendering, whatever the network said.
    if (document.querySelectorAll('h1, h2').length === 0)
      problems.push('no heading on the page')

    return problems
  })
}

/**
 * Controls a CSS background (a `linear-gradient`, a `::before`) paints over, which `elementFromPoint`
 * cannot see. Screenshot, hide every control, screenshot again: a control that is really drawn changes
 * at least one pixel in its own box; one that is painted over changes none.
 */
async function paintedOverControls(page) {
  const boxes = await page.evaluate(() => {
    const found = []
    for (const [index, control] of [...document.querySelectorAll('button, a[href], input, select, textarea')].entries()) {
      const box = control.getBoundingClientRect()
      if (box.width === 0 || box.height === 0)
        continue
      const cs = getComputedStyle(control)
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0)
        continue
      // Only what is fully on screen: a cropped control makes the comparison meaningless.
      if (box.left < 0 || box.top < 0 || box.right > window.innerWidth || box.bottom > window.innerHeight)
        continue
      // Only a control that hit-tests to itself: one under a sticky header is normal scroll-under,
      // which this comparison would misreport as a cover.
      const onTop = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      if (onTop !== control && !control.contains(onTop))
        continue
      found.push({
        index,
        // A pixel or two in from the edge, so a neighbouring control's border is not in the crop.
        x: Math.round(box.left) + 1,
        y: Math.round(box.top) + 1,
        width: Math.max(1, Math.round(box.width) - 2),
        height: Math.max(1, Math.round(box.height) - 2),
        label: `${control.tagName.toLowerCase()}${(control.textContent ?? '').trim().length === 0 ? (control.getAttribute('aria-label') === null ? '(no accessible name)' : `"${control.getAttribute('aria-label')}"`) : `"${(control.textContent ?? '').trim().slice(0, 24)}"`} [${Math.round(box.left)},${Math.round(box.top)}]`,
        // Marked rather than removed: removing one can reflow the ones after it.
        style: cs.cssText,
      })
    }
    return found
  })

  if (boxes.length === 0)
    return []

  const shoot = async () => pngjs.PNG.sync.read(await page.screenshot())

  const visible = await shoot()
  // `visibility: hidden` keeps the box, so nothing moves and the crops still line up.
  await page.evaluate(() => {
    for (const control of document.querySelectorAll('button, a[href], input, select, textarea'))
      control.style.setProperty('visibility', 'hidden', 'important')
  })
  const hidden = await shoot()
  await page.evaluate(() => {
    for (const control of document.querySelectorAll('button, a[href], input, select, textarea'))
      control.style.removeProperty('visibility')
  })

  /** How many pixels differ inside one crop of two same-size images. */
  const changed = (box) => {
    let differing = 0
    for (let y = box.y; y < box.y + box.height; y += 1) {
      for (let x = box.x; x < box.x + box.width; x += 1) {
        const at = (y * visible.width + x) * 4
        if (visible.data[at] !== hidden.data[at]
          || visible.data[at + 1] !== hidden.data[at + 1]
          || visible.data[at + 2] !== hidden.data[at + 2]) {
          differing += 1
        }
      }
    }
    return differing
  }

  return boxes
    .map(box => ({ box, differing: changed(box) }))
    .filter(entry => entry.differing === 0)
    .map(entry => `${entry.box.label} is painted over at ${entry.box.x},${entry.box.y} (no pixel changed when it was hidden)`)
}

/**
 * A `POST` with no body and no `content-length`, as a browser `fetch` or `curl -X POST` sends it.
 * `page.request.post` adds `content-length: 0`, which takes a different path through a body-size guard.
 */
function bodilessPost(base, cookie, pathname) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, base)
    const request = http.request({ hostname: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method: 'POST', headers: { cookie } }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode ?? 0))
    })
    request.on('error', reject)
    request.end()
  })
}

/** Create, start, stop and remove a throwaway server, and load its detail page. */
async function exerciseLifecycle(page, base, cookie) {
  const workspace = 'smoke-probe'
  const created = await page.request.post(`${base}/api/workspaces`, { data: { id: workspace, label: 'Smoke probe' } })
  // An instance that already has this workspace is not a defect; clean it up and carry on.
  if (!created.ok() && created.status() !== 409)
    fail('lifecycle', `POST /api/workspaces answered ${created.status()}`)

  try {
    const entry = await page.request.post(`${base}/api/servers?workspace=${workspace}`, {
      data: { id: 'probe', command: process.execPath, args: ['-e', '0'], bind: 'local' },
    })
    if (!entry.ok()) {
      fail('lifecycle', `declaring a server answered ${entry.status()}`)
      return
    }

    for (const action of ['start', 'stop']) {
      const status = await bodilessPost(base, cookie, `/api/servers/probe/${action}?workspace=${workspace}`)
      if (status >= 300)
        fail('lifecycle', `POST /api/servers/probe/${action} answered ${status} — a bodiless POST must not fail`)
    }
    process.stdout.write(`[smoke] lifecycle: start and stop answered\n`)

    // The server page needs a server, so it is not in the route tables. Stock spells it
    // `/servers/:id`, noc-console `/servers/:id/config`.
    const ui = await servedUi(page, base)
    const configPath = ui === 'noc-console'
      ? `/w/${workspace}/servers/probe/config`
      : `/w/${workspace}/servers/probe`
    await page.goto(`${base}${configPath}`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1600)
    const editor = await page.evaluate(() => ({
      fields: [...document.querySelectorAll('input,select,textarea')].filter(e => e.getClientRects().length > 0).length,
      // `innerText`, not `textContent`: only what a person sees counts.
      // eslint-disable-next-line unicorn/prefer-dom-node-text-content
      text: document.body.innerText,
    }))
    if (!editor.text.includes('probe'))
      fail('lifecycle', `${configPath} does not name the server it is about`)
    if (editor.text.trim().length < 100)
      fail('lifecycle', `${configPath} rendered almost nothing (${editor.text.trim().length} chars)`)
    // Field count is reported, not asserted: stock's page is a detail view whose editor opens from a button.
    process.stdout.write(`[smoke] server detail: ${editor.fields} fields on ${ui}\n`)
  }
  finally {
    await page.request.delete(`${base}/api/workspaces/${workspace}`)
  }
}

/**
 * A form save driven through the UI: a valid `logBufferLines` persists (read back from the panel), and
 * a value under its floor is refused with a message naming the field, never "contract mismatch".
 */
async function exerciseFormSave(page, base) {
  // Its own workspace: `exerciseLifecycle` deletes `smoke-probe`.
  const workspace = 'smoke-form'
  const created = await page.request.post(`${base}/api/workspaces`, { data: { id: workspace, label: 'Smoke form' } })
  if (!created.ok() && created.status() !== 409) {
    fail('form', `POST /api/workspaces answered ${created.status()}`)
    return
  }

  const before = await page.request.get(`${base}/api/settings/workspace?workspace=${workspace}`)
  if (!before.ok()) {
    fail('form', `GET /api/settings/workspace answered ${before.status()}`)
    await page.request.delete(`${base}/api/workspaces/${workspace}`)
    return
  }
  const original = (await before.json()).defaults?.logBufferLines

  await page.goto(`${base}/w/${workspace}/settings`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1500)
  // Stock renders `type="number"`, noc-console `inputmode="numeric"` on a text input.
  const field = page.locator('input[type="number"], input[inputmode="numeric"]').first()
  if (await field.count() === 0) {
    fail('form', 'the workspace settings page has no numeric field to drive in either UI')
    return
  }

  try {
    // A valid save: `900` is above the floor and distinct from any default.
    await field.fill('900')
    await page.getByRole('button', { name: /^save/i }).first().click()
    await page.waitForTimeout(1500)
    const saved = await page.request.get(`${base}/api/settings/workspace?workspace=${workspace}`)
    const readBack = (await saved.json()).defaults?.logBufferLines
    if (readBack !== 900)
      fail('form', `a valid save did not persist — the panel reports ${JSON.stringify(readBack)}, not 900`)

    // The refusal is read from the page, where a person sees it.
    await field.fill('0')
    await page.getByRole('button', { name: /^save/i }).first().click()
    await page.waitForTimeout(1500)
    // `innerText`, not `textContent`: a refusal in a hidden element is not a message.
    // eslint-disable-next-line unicorn/prefer-dom-node-text-content
    const shown = await page.evaluate(() => document.body.innerText)
    if (/contract mismatch/i.test(shown))
      fail('form', 'a refused value answered with "contract mismatch" instead of naming the field')
    if (!/logBufferLines/i.test(shown))
      fail('form', 'a refused value did not name the field it was about')

    process.stdout.write('[smoke] form: a save persists, and a refused value names the field\n')
  }
  finally {
    // Remove the workspace, so a run against a real instance is left as it was found.
    void original
    await page.request.delete(`${base}/api/workspaces/${workspace}`)
  }
}

// A local module stand-in exercises the host page's CSS and failure handling without a CDN in CI.
async function checkReference(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const reference = `${base}/openapi/ui`
  let offline = false
  await page.route('https://cdn.jsdelivr.net/npm/@scalar/api-reference@*/esm.js', route => route.fulfill({
    contentType: 'text/javascript',
    headers: { 'access-control-allow-origin': '*' },
    body: offline
      ? 'export function createApiReference() { throw new Error("unavailable") }'
      : 'export function createApiReference(id) { document.querySelector(id).innerHTML = "<main><ul><li>Reference</li></ul></main>" }',
  }))
  try {
    await page.goto(reference)
    await page.locator('#app li').waitFor({ timeout: 10_000 })
    const fullWidth = await page.evaluate(() => {
      const main = document.querySelector('#app main')
      return main.clientWidth === document.documentElement.clientWidth
        && getComputedStyle(main.querySelector('li')).display === 'list-item'
        && !document.querySelector('#fallback')
    })
    if (!fullWidth)
      fail(reference, 'the offline index styles constrain the interactive reference')

    offline = true
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await page.locator('#fallback li').first().waitFor({ timeout: 10_000 })
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
      fail(reference, 'the mobile route index overflows')
  }
  finally {
    await page.close()
  }
}

async function main() {
  // The browser first: a browser that will not launch must not leave a started panel holding the port.
  const browser = await launchChromium()
  let target
  try {
    target = explicitUrl === null ? await startPanel() : null
  }
  catch (error) {
    await browser.close()
    throw error
  }
  const base = (explicitUrl ?? `http://127.0.0.1:${PORT}`).replace(/\/$/, '')

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    // Reassignable: the mobile pass rebinds it so `walk` and the noise listeners follow the new tab.
    let page = await context.newPage()

    /** Console errors and failed requests are defects; the panel logs neither on a happy path. */
    const noise = []
    page.on('pageerror', error => noise.push(`uncaught: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error')
        noise.push(`console: ${message.text().slice(0, 160)}`)
    })
    page.on('requestfailed', (request) => {
      if (request.url().startsWith(base))
        noise.push(`request failed: ${request.url().slice(base.length)} (${request.failure()?.errorText ?? '?'})`)
    })

    // Sign in through the API the page uses, also against `HHOSTED_SMOKE_URL` (it may have a password).
    const user = target?.user ?? process.env.HHOSTED_SMOKE_USER ?? 'smoke'
    const secret = target?.secret ?? process.env.HHOSTED_SMOKE_SECRET ?? 'smoke-secret-12'
    const response = await page.request.post(`${base}/api/auth/login`, { data: { id: user, secret } })
    if (!response.ok())
      fail('login', `POST /api/auth/login answered ${response.status()} — pass HHOSTED_SMOKE_USER/HHOSTED_SMOKE_SECRET`)

    // For `bodilessPost`, which speaks HTTP directly rather than through Playwright.
    const cookie = (response.headersArray().find(header => header.name.toLowerCase() === 'set-cookie')?.value ?? '').split(';')[0] ?? ''

    // The write paths, in scratch workspaces created and removed, before the read-only walk.
    await exerciseLifecycle(page, base, cookie)
    await exerciseFormSave(page, base)

    const ui = await servedUi(page, base)
    const routes = UIS[ui]
    process.stdout.write(`[smoke] walking ${routes.length} ${ui} routes\n`)

    /** Walk one route and assert everything that holds at any window size. */
    const walk = async (route, label, width) => {
      const where = `${ui} ${route}${width === null ? '' : ` @${width}`}`
      noise.length = 0
      const response = await page.goto(`${base}${route}`, { waitUntil: 'domcontentloaded' })
      if (response === null || !response.ok())
        fail(where, `answered ${response?.status() ?? 'nothing'}`)
        // The SPA route may 200 the shell; the heading check below is what proves it rendered.
      try {
        await page.waitForSelector('h1, h2', { timeout: 15_000 })
      }
      catch {
        fail(where, 'nothing rendered (no heading after 15 s)')
        return
      }
      // The state frame is a second apart; give the first one a moment to land.
      await page.waitForTimeout(1200)

      // An undeclared path is caught by the catch-all and redirected. Read after the settle: the
      // guard rewrites from a Vue watcher, so right after `domcontentloaded` the URL is still unchanged.
      const settled = new URL(page.url()).pathname.replace(/\/$/, '')
      if (settled !== route.replace(/\/$/, ''))
        fail(where, `landed on ${settled || '/'} — this UI does not declare that route, so the catch-all sent it elsewhere`)

      // Two existing routes rendering each other's page. Case-insensitive: noc-console uppercases in CSS.
      // The route's name: stock's top bar marks it (its page `<h1>` may be a workspace or server label).
      const heading = await page.evaluate(() => (document.querySelector('[data-route-title]')?.textContent ?? document.querySelector('h1')?.textContent ?? '').trim())
      if (heading.toLowerCase() !== label.toLowerCase())
        fail(where, `rendered "${heading || '(no heading)'}" but this route is "${label}" — the route exists and shows another page`)

      for (const problem of [...await inspectPage(page), ...await placeholderOverflow(page), ...await namelessControls(page)])
        fail(where, problem)
      for (const problem of await paintedOverControls(page))
        fail(where, problem)

      /**
       * The command palette is a lazy modal, so the checks above never see its search input. Open it
       * where the UI has one (noc-console does not), check, and close it.
       *
       * Focus a visible header button first (the first one is the `lg:hidden` mobile trigger), so
       * there is somewhere for focus to return to on close.
       */
      const trigger = await page.evaluate(() => {
        const candidate = [...document.querySelectorAll('header button')]
          .find(button => !button.closest('[role="dialog"]') && button.getClientRects().length > 0)
        if (!(candidate instanceof HTMLElement))
          return null
        candidate.focus()
        return ((candidate.textContent ?? '').trim() || (candidate.getAttribute('aria-label') ?? '').trim()).slice(0, 30)
      })
      await page.evaluate(() => {
        // `Mod+K` is what the button itself advertises; dispatch the event rather than a real keypress,
        // so the check does not depend on focus having landed anywhere in particular.
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, metaKey: true, bubbles: true }))
      })
      await page.waitForTimeout(600)
      const paletteOpened = await page.evaluate(() => document.querySelector('[role="dialog"]') !== null)
      if (paletteOpened) {
        // Only the input check: `inspectPage` reads the modal's backdrop as a cover.
        for (const problem of await placeholderOverflow(page))
          fail(`${where} (palette)`, problem)

        // Escape must hand focus back to the trigger, not drop it on `<body>`.
        await page.keyboard.press('Escape').catch(() => {})
        await page.waitForTimeout(300)
        if (trigger !== null) {
          const focusAfterClose = await page.evaluate(() => ({
            tag: document.activeElement?.tagName ?? 'none',
            label: (document.activeElement?.textContent ?? document.activeElement?.getAttribute?.('aria-label') ?? '').trim().slice(0, 30),
            isBody: document.activeElement === document.body,
          }))
          if (focusAfterClose.isBody)
            fail(`${where} (palette)`, `closing the palette dropped focus on <body> instead of returning it to "${trigger}"`)
        }
      }

      for (const entry of noise)
        fail(where, entry)
      process.stdout.write(`[smoke] ${where} — ${label}\n`)
    }

    for (const [route, label] of routes)
      await walk(route, label, null)

    // The same routes at a phone width. A fresh context rather than `setViewportSize`, so a
    // media-query re-render cannot leave a half-adjusted DOM for the next route.
    const MOBILE = { width: 390, height: 844 }
    const mobileContext = await browser.newContext({ viewport: MOBILE })
    await mobileContext.addCookies(await context.cookies())
    const mobilePage = await mobileContext.newPage()
    mobilePage.on('pageerror', error => noise.push(`uncaught: ${error.message}`))
    mobilePage.on('console', (message) => {
      if (message.type() === 'error')
        noise.push(`console: ${message.text().slice(0, 160)}`)
    })
    mobilePage.on('requestfailed', (request) => {
      if (request.url().startsWith(base))
        noise.push(`request failed: ${request.url().slice(base.length)} (${request.failure()?.errorText ?? '?'})`)
    })

    // `walk` closes over `page`; rebind it for the mobile pass rather than duplicating the body.
    const desktopPage = page
    page = mobilePage
    try {
      process.stdout.write(`[smoke] the same ${routes.length} routes at ${MOBILE.width}×${MOBILE.height}\n`)
      for (const [route, label] of routes)
        await walk(route, label, MOBILE.width)
    }
    finally {
      page = desktopPage
      await mobileContext.close()
    }

    await checkReference(browser, base)

    // The two unauthenticated reads a UI reaches same-origin, and the spec a client builds on.
    for (const [route, name] of [['/openapi/spec.json', 'OpenAPI spec'], ['/healthz', 'healthz']]) {
      const response = await page.request.get(`${base}${route}`)
      if (!response.ok())
        fail(route, `${name} answered ${response.status()}`)
    }

    await context.close()
  }
  finally {
    await browser.close()
    if (target !== null && !keep)
      await target.stop()
    if (target !== null)
      process.stdout.write(`[smoke] state ${target.home}${keep ? ' (kept — the panel is still up)' : ''}\n`)
  }

  if (failures.length > 0) {
    process.stderr.write(`\n${failures.length} problem(s):\n`)
    for (const failure of failures)
      process.stderr.write(`  - ${failure}\n`)
    process.exit(1)
  }
  process.stdout.write(`\n[smoke] routes clean, spec and healthz answered\n`)
}

await main()
