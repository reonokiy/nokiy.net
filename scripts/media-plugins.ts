import fs from 'fs-extra'
import yaml from 'js-yaml'
import sharp from 'sharp'

const WATCH_DATA_ID = 'virtual:watch-data'

export function WatchDataPlugin() {
  const WATCH_TYPES = ['movie', 'drama', 'anime'] as const

  async function loadWatchData() {
    const { default: fg } = await import('fast-glob')
    const result: Record<string, any[]> = {}

    for (const type of WATCH_TYPES) {
      const files = await fg(`watch/${type}/*.yaml`, { cwd: process.cwd() })
      result[type] = files.map((file) => {
        const raw = fs.readFileSync(file, 'utf-8')
        return yaml.load(raw) as any
      })
    }

    return result
  }

  return {
    name: 'watch-data',
    resolveId(id: string) {
      if (id === WATCH_DATA_ID)
        return `\0${WATCH_DATA_ID}`
    },
    async load(id: string) {
      if (id !== `\0${WATCH_DATA_ID}`)
        return
      const data = await loadWatchData()
      return `export default ${JSON.stringify(data)}`
    },
  }
}

const PHOTO_META_ID = 'virtual:photo-meta'

export function PhotoMetaPlugin() {
  const cache = new Map<string, { width: number, height: number, placeholder: string, mtime: number }>()

  return {
    name: 'photo-meta',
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
