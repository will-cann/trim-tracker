import { readdirSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import { configDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { BLOG_BASE_PATH, STATIC_PUBLIC_PATHS } from './shared/site/publicPaths'

const SITE_ORIGIN = 'https://neurocann.app'

/**
 * Emits `sitemap.xml` for the public site: the static pages from
 * `shared/site/publicPaths.ts` plus one entry per blog post (`src/content/blog/*.md`,
 * slug = filename, matching `src/lib/blog.ts`). `public/robots.txt` points at it.
 */
function sitemapPlugin(): Plugin {
  return {
    name: 'neurocann-sitemap',
    apply: 'build',
    generateBundle() {
      const blogSlugs = readdirSync(new URL('./src/content/blog', import.meta.url))
        .filter((f) => f.endsWith('.md'))
        .map((f) => f.replace(/\.md$/, ''))
        .sort()
      const paths = [...STATIC_PUBLIC_PATHS, ...blogSlugs.map((s) => `${BLOG_BASE_PATH}/${encodeURIComponent(s)}`)]
      const urls = paths.map((p) => `  <url><loc>${SITE_ORIGIN}${p}</loc></url>`).join('\n')
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), sitemapPlugin()],
  define: {
    // Build identity for bug reports (src/lib/bugReport.ts). Netlify sets COMMIT_REF at build time.
    'import.meta.env.VITE_APP_COMMIT': JSON.stringify(process.env.COMMIT_REF || process.env.VITE_APP_COMMIT || ''),
  },
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        manifest: 'manifest.html',
      },
    },
  },
  server: {
    // Local growth server (growth/, `npm run dev` there). Mirrors the netlify.toml proxy.
    proxy: {
      '/api/growth': {
        target: process.env.GROWTH_DEV_URL || 'http://localhost:8787',
        rewrite: (path) => path.replace(/^\/api\/growth/, ''),
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    // growth/ is its own package with its own (Postgres-backed) vitest suite.
    exclude: [...configDefaults.exclude, 'growth/**'],
  },
})
