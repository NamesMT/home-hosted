import type { Plugin } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { precompile } from '@ark/aot/unplugin'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import vueDevTools from 'vite-plugin-vue-devtools'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

/**
 * Serves the brand's favicon from the one place it lives, `docs/branding/`, in dev and in the build.
 * Not a symlink: npm drops those from the tarball, and a Windows checkout may write a text file instead.
 */
function brandFavicons(): Plugin {
  const brand = path.join(repoRoot, 'docs', 'branding')
  const files = { 'favicon.ico': 'favicon.ico', 'favicon.svg': 'logo-mark.svg' }

  return {
    name: 'hh:brand-favicons',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.split('?')[0]?.slice(1) ?? ''
        const source = files[name as keyof typeof files]
        if (source === undefined)
          return next()
        res.setHeader('Content-Type', name.endsWith('.svg') ? 'image/svg+xml' : 'image/x-icon')
        res.end(fs.readFileSync(path.join(brand, source)))
      })
    },
    generateBundle() {
      for (const [name, source] of Object.entries(files))
        this.emitFile({ type: 'asset', fileName: name, source: fs.readFileSync(path.join(brand, source)) })
    },
  }
}

/**
 * A dev UI proxies `/api` to the panel `pnpm dev` started. Both sit in the 6xxx
 * range by default, so a dev instance never fights an installed panel's 3999.
 * Override with `HHOSTED_DEV_UI_PORT` / `HHOSTED_DEV_PANEL`.
 */
const devUiPort = Number(process.env.HHOSTED_DEV_UI_PORT ?? 6601)
const devPanel = process.env.HHOSTED_DEV_PANEL ?? 'http://127.0.0.1:6600'

/** A UI only validates with a schema. The build fails on a read it can see of what this leaves out. */
const VALIDATE_ONLY = {
  'meta': false,
  '~standard': false,
  'methods': false,
  'withContext': false,
  'expression': false,
  'description': false,
  'json': false,
  'toJSON': false,
  'toJsonSchema': false,
  '~standard.jsonSchema': false,
} as const

/**
 * Every UI under `uis/` is a Vite app rooted at its own directory.
 * `@server` is types-only (the typed RPC client) — never import runtime server code.
 */
export function createUiConfig(uiDir: string) {
  return defineConfig(({ command }) => ({
    root: uiDir,
    plugins: [
      vue(),
      // Not in dev, where Vue reads a template through `$setup`, which the precompiler cannot follow.
      ...(command === 'build' ? [precompile.vite({ preset: 'smallest', prune: false, members: VALIDATE_ONLY, tsconfig: `${uiDir}tsconfig.json` })] : []),
      tailwindcss(),
      brandFavicons(),
      ...(command === 'serve' ? [vueDevTools()] : []),
    ],
    resolve: {
      alias: {
        '#src/shared/lazy': `${repoRoot}${command === 'build' ? 'uis/precompiled-lazy.ts' : 'src/shared/lazy.ts'}`,
        '@': `${uiDir}src`,
        '@shared': `${repoRoot}src/shared`,
        '@ui-shared': `${repoRoot}uis/shared`,
        '@server': `${repoRoot}src`,
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      // These UIs are hand-rolled and small; one chunk keeps the first paint cheap.
      chunkSizeWarningLimit: 900,
      // Reka loads a popover's content on demand. A page open through an upgrade has lost that file, and
      // its confirmations would not open: keep it all in what the page loads first.
      rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'reka', test: /node_modules[\\/]reka-ui/ }] } } },
    },
    server: {
      host: '127.0.0.1',
      port: devUiPort,
      strictPort: true,
      fs: { allow: [repoRoot] },
      proxy: {
        '/api': { target: devPanel, changeOrigin: false },
        // The panel's two unauthenticated reads (`docs/UI_CREATION.md`). Unproxied, Vite answers
        // `index.html` for them.
        '/healthz': { target: devPanel, changeOrigin: false },
        '/openapi': { target: devPanel, changeOrigin: false },
      },
    },
  }))
}
