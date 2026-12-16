import { wgslVitePlugin } from '@vgpu/wgsl/loader-vite'
import matter from 'gray-matter'
import Icons from 'unplugin-icons/vite'
import SVG from 'vite-svg-loader'
import { MermaidPlugin } from './scripts/mermaid-plugin'

const markdownSources = new Map<string, string>()

export default defineNuxtConfig({
  srcDir: 'src/',
  serverDir: 'server/',
  compatibilityDate: '2026-03-05',
  ssr: true,
  experimental: {
    // Custom view-transitions.client.ts owns document.startViewTransition so Safari swipe-back,
    // scroll synchronization, and same-path filter transitions stay strictly coordinated.
    viewTransition: false,
    // Disable Nuxt's beforeResolve navigationRepaint guard: it registers inside onNuxtReady
    // (after our startViewTransition freezes rAF), causing a deterministic 100ms timeout stall
    // on every single route navigation.
    navigationRepaint: false,
    appManifest: false,
  },
  telemetry: false,
  typescript: {
    tsConfig: {
      compilerOptions: { noUncheckedIndexedAccess: false },
      exclude: ['../src/components/ListDemos.vue'],
    },
  },
  devtools: { enabled: false },
  modules: ['@nuxt/content', '@unocss/nuxt', '@pinia/nuxt', '@vueuse/nuxt'],
  components: [{ path: '~/components', pathPrefix: false, ignore: ['ListDemos.vue'] }],
  vue: {
    compilerOptions: {
      isCustomElement: tag => tag === 'altcha-widget',
    },
  },
  css: [
    '@unocss/reset/tailwind.css',
    'floating-vue/dist/style.css',
    'markdown-it-github-alerts/styles/github-colors-light.css',
    'markdown-it-github-alerts/styles/github-colors-dark-class.css',
    'markdown-it-github-alerts/styles/github-base.css',
    'katex/dist/katex.min.css',
    '@shikijs/twoslash/style-rich.css',
    '@shikijs/magic-move/style.css',
    '~/styles/main.css',
    '~/styles/prose.css',
    '~/styles/markdown.css',
  ],
  app: {
    head: {
      title: 'Nokiy',
      htmlAttrs: { lang: 'en' },
      bodyAttrs: { class: 'font-sans text-gray-700 dark:text-gray-200 relative' },
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'author', content: 'Nokiy' },
        { name: 'theme-color', content: '#ffffff', media: '(prefers-color-scheme: light)' },
        { name: 'theme-color', content: '#050505', media: '(prefers-color-scheme: dark)' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
        { name: 'apple-mobile-web-app-title', content: 'Nokiy' },
      ],
      link: [
        { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
        { rel: 'alternate', type: 'application/rss+xml', title: 'Nokiy\'s Blog', href: '/feed.xml' },
        { rel: 'manifest', href: '/manifest.webmanifest' },
        { rel: 'apple-touch-icon', href: '/og-icon.png' },
      ],
      script: [
        {
          innerHTML: 'try{let s=null;try{s=localStorage.getItem(\'vueuse-color-scheme\')}catch{}const d=s===\'dark\'||((!s||s===\'auto\')&&matchMedia(\'(prefers-color-scheme: dark)\').matches);document.documentElement.classList.toggle(\'dark\',d);let m=document.querySelector(\'meta[name="theme-color"][data-dynamic-theme-color]\');if(!m){m=document.createElement(\'meta\');m.name=\'theme-color\';m.setAttribute(\'data-dynamic-theme-color\',\'\');const f=document.head.querySelector(\'meta[name="theme-color"]\');document.head.insertBefore(m,f&&f.parentNode===document.head?f:null)}m.content=d?\'#050505\':\'#ffffff\'}catch{}',
        },
        {
          type: 'speculationrules',
          innerHTML: JSON.stringify({
            prefetch: [
              {
                where: {
                  and: [
                    { href_matches: ['/', '/posts', '/posts/*', '/notes', '/notes/*', '/photos', '/photos/*'] },
                    { not: { href_matches: ['/admin', '/admin/*', '/oauth', '/oauth/*', '/api/*'] } },
                    { not: { selector_matches: '.nuxt-hydrated a, [rel~=nofollow], [download], [target=_blank]' } },
                  ],
                },
                eagerness: 'moderate',
              },
            ],
          }),
        },
      ],
    },
  },
  content: {
    // Store the derived build-time SQLite database under /tmp so readOnlyRootFilesystem pods work cleanly.
    database: {
      type: 'sqlite',
      filename: process.env.NUXT_CONTENT_SQLITE_PATH || '/tmp/nuxt-content.sqlite',
    },
    experimental: { sqliteConnector: 'native' },
    build: {
      markdown: {
        toc: { depth: 4, searchDepth: 4 },
        remarkPlugins: { 'remark-math': {} },
        rehypePlugins: { 'rehype-katex': {} },
        highlight: { theme: { dark: 'vitesse-dark', default: 'vitesse-light' } },
      },
    },
  },
  hooks: {
    // Keep critical preload/modulepreload hints; load optional chunks on demand
    // so proxied requests do not emit wasteful Sec-Purpose: prefetch fetches.
    'build:manifest': function (manifest) {
      for (const chunk of Object.values(manifest))
        chunk.prefetch = false
    },
    'components:extend': function (components) {
      for (const component of components) {
        if (['PhotoGalleryAll', 'SubNav', 'ListPosts', 'MermaidDiagram', 'TableOfContents', 'ProsePre', 'CommentSection', 'NoteStream', 'MixedTimeline'].includes(component.pascalName))
          component.global = true
      }
    },
    'content:file:beforeParse': function (ctx) {
      if (ctx.file.id.endsWith('.md')) {
        markdownSources.set(ctx.file.id, matter(ctx.file.body).content)
        ctx.file.body = ctx.file.body
          .replace(/```mermaid[ \t]*\n([\s\S]*?)```/g, (_, code) => `::mermaid-diagram{code="${encodeURIComponent(code.trim())}"}\n::`)
          .replace(/\[\[toc\]\]/g, '::table-of-contents\n::')
      }
    },
    'content:file:afterParse': function (ctx) {
      const source = markdownSources.get(ctx.file.id)
      if (source !== undefined) {
        ctx.content.rawbody = source
        markdownSources.delete(ctx.file.id)
      }
    },
  },
  routeRules: {
    '/AGENTS.md': { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } },
    '/.well-known/matrix/**': { headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json; charset=utf-8' } },
    '/assets/fonts/**': { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } },
    '/sw.js': { headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate', 'Service-Worker-Allowed': '/' } },
    '/manifest.webmanifest': { headers: { 'Cache-Control': 'public, max-age=3600', 'Content-Type': 'application/manifest+json; charset=utf-8' } },
    '/favicon.svg': { headers: { 'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800' } },
    '/favicon.png': { headers: { 'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800' } },
    '/og-icon.png': { headers: { 'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800' } },
    '/logo.svg': { headers: { 'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800' } },
    '/logo-dark.svg': { headers: { 'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800' } },
    '/admin': { headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' } },
    '/admin/**': { headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' } },
    '/oauth': { headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' } },
    '/oauth/**': { headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' } },
  },
  vite: {
    plugins: [wgslVitePlugin({ minify: true }), MermaidPlugin(), Icons(), SVG({ svgo: false, defaultImport: 'url' })],
  },
  nitro: {
    preset: 'node-server',
    externals: {
      // Keep native/heavy runtime libraries external so Node 24 loads them from node_modules cleanly.
      external: ['sharp', 'pg', 'pg-native', '@napi-rs/image'],
    },
  },
})
