import { resolve } from 'node:path'
import matter from 'gray-matter'
import Icons from 'unplugin-icons/vite'
import SVG from 'vite-svg-loader'
import { contentDatabaseId, outlineBaseUrl, outlineCollection, outlineDatabaseId } from './config/deployment'
import { PhotoMetaPlugin } from './scripts/media-plugins'
import { MermaidPlugin } from './scripts/mermaid-plugin'

const markdownSources = new Map<string, string>()

export default defineNuxtConfig({
  srcDir: 'src/',
  serverDir: 'server/',
  compatibilityDate: '2026-03-05',
  ssr: true,
  runtimeConfig: {
    outline: {
      baseUrl: outlineBaseUrl,
      collection: outlineCollection,
      apiKey: '',
      webhookSecret: '',
    },
  },
  typescript: { tsConfig: { compilerOptions: { noUncheckedIndexedAccess: false }, exclude: ['../src/components/ListDemos.vue'] } },
  devtools: { enabled: false },
  modules: ['@nuxt/content', '@unocss/nuxt', '@pinia/nuxt', '@vueuse/nuxt'],
  components: [{ path: '~/components', pathPrefix: false, ignore: ['ListDemos.vue'] }],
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
      meta: [{ name: 'author', content: 'Nokiy' }],
      link: [
        { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
        { rel: 'alternate', type: 'application/rss+xml', title: 'Nokiy\'s Blog', href: '/feed.xml' },
      ],
      script: [{ innerHTML: 'try { const s=localStorage.getItem(\'vueuse-color-scheme\'); document.documentElement.classList.toggle(\'dark\',s===\'dark\'||((!s||s===\'auto\')&&matchMedia(\'(prefers-color-scheme: dark)\').matches)) } catch {}' }],
    },
  },
  content: {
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
    // Cloudflare refuses Sec-Purpose: prefetch for Worker requests (503).
    // Keep critical preload/modulepreload hints; load optional chunks on demand.
    'build:manifest': function (manifest) {
      for (const chunk of Object.values(manifest)) chunk.prefetch = false
    },
    'components:extend': function (components) {
      for (const component of components) {
        if (['PhotoGalleryAll', 'SubNav', 'ListPosts', 'MermaidDiagram', 'TableOfContents', 'ProsePre'].includes(component.pascalName))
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
  },
  vite: {
    plugins: [MermaidPlugin(), PhotoMetaPlugin(), Icons(), SVG({ svgo: false, defaultImport: 'url' })],
  },
  nitro: {
    preset: 'cloudflare_module',
    devStorage: { outline: { driver: 'fs', base: './.data/outline' } },
    serverAssets: [
      { baseName: 'repository-feed', dir: resolve('temp/feed') },
      { baseName: 'markdown', dir: resolve('temp/markdown') },
    ],
    cloudflare: {
      deployConfig: true,
      wrangler: {
        name: 'nokiy-net',
        observability: { enabled: true },
        vars: {
          NUXT_OUTLINE_BASE_URL: outlineBaseUrl,
          NUXT_OUTLINE_COLLECTION: outlineCollection,
        },
        d1_databases: [
          { binding: 'DB', database_name: 'nokiy-net-content', database_id: contentDatabaseId },
          ...outlineDatabaseId
            ? [{
                binding: 'OUTLINE_DB',
                database_name: 'nokiy-net-outline',
                database_id: outlineDatabaseId,
              }]
            : [],
        ],
      },
    },
  },
})
