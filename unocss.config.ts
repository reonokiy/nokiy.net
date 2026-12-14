import type { WebFontsProcessor } from '@unocss/preset-web-fonts'
import { createHash } from 'node:crypto'
import dns from 'node:dns'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createLocalFontProcessor } from '@unocss/preset-web-fonts/local'
import {
  defineConfig,
  presetAttributify,
  presetIcons,
  presetWebFonts,
  presetWind3,
  transformerDirectives,
} from 'unocss'

// Avoid Node 24 Happy Eyeballs IPv6 connect timeouts on CI/Docker runners when
// localizing Google Fonts at build time.
dns.setDefaultResultOrder('ipv4first')

const FONT_FETCH_CONCURRENCY = 8
const FONT_FETCH_RETRIES = 4
let activeFontFetches = 0
const fontFetchQueue: Array<() => void> = []

async function withFontFetchSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeFontFetches >= FONT_FETCH_CONCURRENCY) {
    await new Promise<void>(resolveSlot => fontFetchQueue.push(resolveSlot))
  }
  activeFontFetches++
  try {
    return await task()
  }
  finally {
    activeFontFetches--
    fontFetchQueue.shift()?.()
  }
}

async function resilientFontFetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> {
  return withFontFetchSlot(async () => {
    let lastError: unknown
    for (let attempt = 1; attempt <= FONT_FETCH_RETRIES; attempt++) {
      try {
        const res = await fetch(input, {
          ...init,
          signal: init?.signal ?? AbortSignal.timeout(15_000),
        })
        if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429))
          return res
        lastError = new Error(`HTTP ${res.status} fetching font`)
      }
      catch (err) {
        lastError = err
      }
      if (attempt < FONT_FETCH_RETRIES)
        await new Promise(resolveWait => setTimeout(resolveWait, 250 * attempt))
    }
    throw lastError
  })
}

/**
 * Google Fonts serves Noto Sans SC / JP subsets through extensionless `/l/font?kit=...`
 * endpoints that UnoCSS's built-in local font processor skips. Localize those too so
 * CJK text renders crisply offline without hitting fonts.gstatic.com.
 */
function createExtensionlessFontLocalizer(): WebFontsProcessor {
  const fontDir = resolve(import.meta.dirname, 'public/assets/fonts')
  const urlPattern = /url\((['"]?)(https:\/\/fonts\.gstatic\.com\/[^)'"]+)\1\)/g

  return {
    async transformCSS(css) {
      const matches = [...css.matchAll(urlPattern)]
      if (!matches.length)
        return css

      await mkdir(fontDir, { recursive: true })
      const replacements = new Map<string, string>()

      await Promise.all([...new Set(matches.map(m => m[2]))].map(async (remoteUrl) => {
        const hash = createHash('sha256').update(remoteUrl).digest('hex').slice(0, 12)
        const filename = `gfont-${hash}.woff2`
        const localPath = join(fontDir, filename)

        if (!existsSync(localPath)) {
          try {
            const res = await resilientFontFetch(remoteUrl, {
              headers: {
                'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              },
            })
            if (!res.ok)
              return
            await writeFile(localPath, Buffer.from(await res.arrayBuffer()))
          }
          catch {
            return
          }
        }
        replacements.set(remoteUrl, `/assets/fonts/${filename}`)
      }))

      if (!replacements.size)
        return css

      return css.replace(urlPattern, (full, quote, remoteUrl) => {
        const localUrl = replacements.get(remoteUrl)
        return localUrl ? `url(${quote}${localUrl}${quote})` : full
      })
    },
  }
}

export default defineConfig({
  content: {
    filesystem: [
      resolve(import.meta.dirname, 'content/**/*.md'),
      resolve(import.meta.dirname, 'nuxt.config.ts'),
    ],
  },
  shortcuts: [
    {
      'bg-base': 'bg-white dark:bg-black',
      'color-base': 'text-black dark:text-white',
      'border-base': 'border-[#8884]',
    },
    [/^btn-(\w+)$/, ([_, color]) => `op50 px2.5 py1 transition-all duration-200 ease-out no-underline! hover:(op100 text-${color} bg-${color}/10) border border-base! rounded`],
  ],
  rules: [
    [/^slide-enter-(\d+)$/, ([_, n]) => ({
      '--enter-stage': n,
    })],
  ],
  presets: [
    presetIcons({
      extraProperties: {
        'display': 'inline-block',
        'height': '1.2em',
        'width': '1.2em',
        'vertical-align': 'text-bottom',
      },
    }),
    presetAttributify(),
    presetWind3(),
    presetWebFonts({
      fonts: {
        sans: [
          { name: 'Inter', weights: ['400', '500', '600', '700', '800'], italic: true },
          { name: 'PingFang SC', provider: 'none' },
          { name: 'Microsoft YaHei', provider: 'none' },
          { name: 'Noto Sans SC', provider: 'none' },
          { name: 'Noto Sans JP', provider: 'none' },
        ],
        mono: [
          { name: 'DM Mono', weights: ['400', '500'], italic: true },
          { name: 'PingFang SC', provider: 'none' },
          { name: 'Microsoft YaHei', provider: 'none' },
          { name: 'Noto Sans SC', provider: 'none' },
          { name: 'Noto Sans JP', provider: 'none' },
        ],
        condensed: 'Roboto Condensed',
        wisper: 'Bad Script',
        jp: {
          name: 'Noto Sans JP',
          weights: ['400', '500', '600', '700', '800'],
        },
        sc: {
          name: 'Noto Sans SC',
          weights: ['400', '500', '600', '700', '800'],
          italic: true,
        },
      },
      timeouts: {
        warning: 5_000,
        failure: 30_000,
      },
      processors: [
        createLocalFontProcessor({ fetch: resilientFontFetch as typeof fetch }),
        createExtensionlessFontLocalizer(),
      ],
    }),
  ],
  transformers: [
    transformerDirectives(),
  ],
  safelist: [
    'i-ri-menu-2-fill',
  ],
})
