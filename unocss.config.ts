import type { WebFontsProcessor } from '@unocss/preset-web-fonts'
import { createHash } from 'node:crypto'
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
            const res = await fetch(remoteUrl, {
              headers: {
                'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              },
              signal: AbortSignal.timeout(15_000),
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
          { name: 'Inter', italic: true },
          { name: 'PingFang SC', provider: 'none' },
          { name: 'Microsoft YaHei', provider: 'none' },
          { name: 'Noto Sans SC', provider: 'none' },
          { name: 'Noto Sans JP', provider: 'none' },
        ],
        mono: [
          'DM Mono',
          { name: 'PingFang SC', provider: 'none' },
          { name: 'Microsoft YaHei', provider: 'none' },
          { name: 'Noto Sans SC', provider: 'none' },
          { name: 'Noto Sans JP', provider: 'none' },
        ],
        condensed: 'Roboto Condensed',
        wisper: 'Bad Script',
        jp: 'Noto Sans JP',
        sc: {
          name: 'Noto Sans SC',
          weights: ['400', '500', '600', '700', '800'],
          italic: true,
        },
      },
      processors: [createLocalFontProcessor(), createExtensionlessFontLocalizer()],
    }),
  ],
  transformers: [
    transformerDirectives(),
  ],
  safelist: [
    'i-ri-menu-2-fill',
  ],
})
