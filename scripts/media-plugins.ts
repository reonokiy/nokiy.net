import type { Plugin } from 'vite'
import { resolve } from 'node:path'
import fs from 'fs-extra'
import sharp from 'sharp'

const PHOTO_META_ID = 'virtual:photo-meta'

export function PhotoMetaPlugin(): Plugin {
  const cache = new Map<string, { width: number, height: number, placeholder: string, mtime: number }>()
  let serverBuild = false
  async function writePhotoCatalog(urls?: Map<string, string>) {
    const { default: fg } = await import('fast-glob')
    const photos = await Promise.all((await fg('photos/**/*.{jpg,png,JPG,PNG}')).map(async (file) => {
      const data = await fs.readJSON(file.replace(/\.\w+$/, '.json')).catch(() => ({})) as { date?: string, text?: string }
      const url = urls ? urls.get(file) : `/@fs${resolve(file)}`
      if (!url)
        throw new Error(`Missing public photo asset: ${file}`)
      return { ...data, name: file.replace(/^photos\//, '').replace(/\.\w+$/, ''), url }
    }))
    photos.sort((a, b) => a.date && b.date ? b.date.localeCompare(a.date) : a.date ? -1 : b.date ? 1 : b.name.localeCompare(a.name))
    await fs.outputJSON('temp/markdown/photos.json', photos.map(({ url, text }) => ({ url, text })))
  }

  return {
    name: 'photo-meta',
    async configResolved(config) {
      serverBuild = !!config.build.ssr
      if (config.command === 'serve' && !serverBuild)
        await writePhotoCatalog()
    },
    async writeBundle(_options, bundle) {
      if (serverBuild)
        return
      const urls = new Map<string, string>()
      for (const asset of Object.values(bundle)) {
        if (asset.type !== 'asset')
          continue
        for (const name of asset.originalFileNames) {
          const photo = name.match(/(?:^|\/)photos\/(.+)$/)
          if (photo)
            urls.set(`photos/${photo[1]}`, `/${asset.fileName}`)
        }
      }
      await writePhotoCatalog(urls)
    },
    resolveId(id: string) {
      if (id === PHOTO_META_ID)
        return `\0${PHOTO_META_ID}`
    },
    async load(id: string) {
      if (id !== `\0${PHOTO_META_ID}`)
        return

      const { default: fg } = await import('fast-glob')
      const files = await fg('photos/**/*.{jpg,jpeg,png,JPG,JPEG,PNG}', { cwd: process.cwd() })
      const meta: Record<string, { width: number, height: number, placeholder: string }> = {}

      await Promise.all(files.map(async (file) => {
        const stat = await fs.stat(file)
        const mtime = stat.mtimeMs
        const key = file

        let entry = cache.get(key)
        if (!entry || entry.mtime !== mtime) {
          const buffer = await fs.readFile(file)
          const img = sharp(buffer)
          const { width, height } = await img.metadata()
          const thumb = await img.resize(20).webp({ quality: 20 }).toBuffer()
          const placeholder = `data:image/webp;base64,${thumb.toString('base64')}`
          entry = { width: width!, height: height!, placeholder, mtime }
          cache.set(key, entry)
        }

        const name = file.replace(/^photos\//, '').replace(/\.\w+$/, '')
        meta[name] = { width: entry.width, height: entry.height, placeholder: entry.placeholder }
      }))

      return `export default ${JSON.stringify(meta)}`
    },
  }
}
