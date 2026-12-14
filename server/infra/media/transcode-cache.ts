import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface CachedMediaValue {
  bytes: Uint8Array
  contentType: string
}

export interface MediaTranscodeCacheGetResult extends CachedMediaValue {
  cacheStatus: 'HIT' | 'MISS' | 'BYPASS'
}

export interface MediaTranscodeCacheStats {
  entries: number
  totalBytes: number
  maxBytes: number
}

export interface MediaTranscodeCache {
  getOrCompute: (
    key: string,
    ext: string,
    compute: () => Promise<CachedMediaValue>,
  ) => Promise<MediaTranscodeCacheGetResult>
  stats: () => MediaTranscodeCacheStats
  clear: () => Promise<void>
}

interface DiskEntry {
  fileKey: string
  path: string
  size: number
  contentType: string
  mtimeMs: number
}

interface MemoryEntry {
  bytes: Uint8Array
  contentType: string
  size: number
}

const EXT_TO_CONTENT_TYPE: Record<string, string> = {
  jxl: 'image/jxl',
  avif: 'image/avif',
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
}

function hashCacheKey(key: string, ext: string): { fileKey: string, normalizedExt: string } {
  const normalizedExt = ext.replace(/^\./, '').toLowerCase() || 'bin'
  const hash = createHash('sha256').update(key).digest('hex')
  return {
    fileKey: `${hash}.${normalizedExt}`,
    normalizedExt,
  }
}

function createMemoryTranscodeCache(maxBytes: number): MediaTranscodeCache {
  const entries = new Map<string, MemoryEntry>()
  const inFlight = new Map<string, Promise<MediaTranscodeCacheGetResult>>()
  let totalBytes = 0
  const maxEntryBytes = Math.max(1, Math.floor(maxBytes / 2))

  function evictIfNeeded() {
    while (totalBytes > maxBytes && entries.size > 0) {
      const oldestKey = entries.keys().next().value
      if (!oldestKey)
        break
      const oldest = entries.get(oldestKey)
      entries.delete(oldestKey)
      if (oldest)
        totalBytes -= oldest.size
    }
  }

  return {
    async getOrCompute(key, ext, compute) {
      const { fileKey } = hashCacheKey(key, ext)
      const hit = entries.get(fileKey)
      if (hit) {
        entries.delete(fileKey)
        entries.set(fileKey, hit)
        return {
          bytes: hit.bytes,
          contentType: hit.contentType,
          cacheStatus: 'HIT',
        }
      }

      const pending = inFlight.get(fileKey)
      if (pending)
        return pending

      const job = (async (): Promise<MediaTranscodeCacheGetResult> => {
        const computed = await compute()
        if (computed.bytes.byteLength > maxEntryBytes)
          return { ...computed, cacheStatus: 'BYPASS' }

        const prev = entries.get(fileKey)
        if (prev) {
          entries.delete(fileKey)
          totalBytes -= prev.size
        }

        const size = computed.bytes.byteLength
        entries.set(fileKey, {
          bytes: computed.bytes,
          contentType: computed.contentType,
          size,
        })
        totalBytes += size
        evictIfNeeded()

        return { ...computed, cacheStatus: 'MISS' }
      })().finally(() => {
        if (inFlight.get(fileKey) === job)
          inFlight.delete(fileKey)
      })

      inFlight.set(fileKey, job)
      return job
    },

    stats() {
      return {
        entries: entries.size,
        totalBytes,
        maxBytes,
      }
    },

    async clear() {
      entries.clear()
      totalBytes = 0
    },
  }
}

/**
 * Create a bounded LRU transcode cache backed by disk under `options.dir`,
 * falling back to in-memory LRU when `dir` is omitted.
 */
export function createDiskTranscodeCache(options: {
  dir?: string
  maxBytes: number
}): MediaTranscodeCache {
  const maxBytes = Math.max(1024, Math.floor(options.maxBytes))
  if (!options.dir)
    return createMemoryTranscodeCache(maxBytes)

  const dir = options.dir
  const maxEntryBytes = Math.max(1, Math.floor(maxBytes / 2))
  const entries = new Map<string, DiskEntry>()
  const inFlight = new Map<string, Promise<MediaTranscodeCacheGetResult>>()
  let totalBytes = 0
  let initPromise: Promise<void> | undefined

  async function evictOldestIfNeeded() {
    while (totalBytes > maxBytes && entries.size > 0) {
      const oldestKey = entries.keys().next().value
      if (!oldestKey)
        break
      const oldest = entries.get(oldestKey)
      entries.delete(oldestKey)
      if (oldest) {
        totalBytes = Math.max(0, totalBytes - oldest.size)
        await rm(oldest.path, { force: true }).catch(() => {})
      }
    }
  }

  async function ensureLoaded(): Promise<void> {
    initPromise ??= (async () => {
      await mkdir(dir, { recursive: true })
      const dirents = await readdir(dir, { withFileTypes: true })
      const scanned: DiskEntry[] = []

      for (const entry of dirents) {
        if (!entry.isFile())
          continue
        const fullPath = join(dir, entry.name)
        if (entry.name.endsWith('.tmp') || entry.name.startsWith('.')) {
          await rm(fullPath, { force: true }).catch(() => {})
          continue
        }
        const dotIdx = entry.name.lastIndexOf('.')
        if (dotIdx <= 0)
          continue
        const ext = entry.name.slice(dotIdx + 1).toLowerCase()
        const contentType = EXT_TO_CONTENT_TYPE[ext]
        if (!contentType)
          continue
        const info = await stat(fullPath).catch(() => null)
        if (!info || !info.isFile())
          continue
        scanned.push({
          fileKey: entry.name,
          path: fullPath,
          size: info.size,
          contentType,
          mtimeMs: info.mtimeMs,
        })
      }

      // Insert oldest-first so ES6 Map iteration evicts least recently modified items first.
      scanned.sort((a, b) => a.mtimeMs - b.mtimeMs)
      for (const item of scanned) {
        entries.set(item.fileKey, item)
        totalBytes += item.size
      }
      await evictOldestIfNeeded()
    })().catch((err) => {
      initPromise = undefined
      throw err
    })

    await initPromise
  }

  return {
    async getOrCompute(key, ext, compute) {
      const { fileKey, normalizedExt } = hashCacheKey(key, ext)

      try {
        await ensureLoaded()
      }
      catch {
        const computed = await compute()
        return { ...computed, cacheStatus: 'BYPASS' }
      }

      const hit = entries.get(fileKey)
      if (hit) {
        try {
          const data = await readFile(hit.path)
          entries.delete(fileKey)
          entries.set(fileKey, hit)
          return {
            bytes: new Uint8Array(data),
            contentType: hit.contentType,
            cacheStatus: 'HIT',
          }
        }
        catch {
          entries.delete(fileKey)
          totalBytes = Math.max(0, totalBytes - hit.size)
        }
      }

      const pending = inFlight.get(fileKey)
      if (pending)
        return pending

      const job = (async (): Promise<MediaTranscodeCacheGetResult> => {
        const computed = await compute()
        if (computed.bytes.byteLength > maxEntryBytes)
          return { ...computed, cacheStatus: 'BYPASS' }

        const finalPath = join(dir, fileKey)
        const tmpPath = join(dir, `.${fileKey}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
        try {
          await writeFile(tmpPath, computed.bytes)
          await rename(tmpPath, finalPath)

          const prev = entries.get(fileKey)
          if (prev) {
            entries.delete(fileKey)
            totalBytes = Math.max(0, totalBytes - prev.size)
          }

          const size = computed.bytes.byteLength
          entries.set(fileKey, {
            fileKey,
            path: finalPath,
            size,
            contentType: computed.contentType || EXT_TO_CONTENT_TYPE[normalizedExt] || 'application/octet-stream',
            mtimeMs: Date.now(),
          })
          totalBytes += size
          await evictOldestIfNeeded()
          return { ...computed, cacheStatus: 'MISS' }
        }
        catch {
          await rm(tmpPath, { force: true }).catch(() => {})
          return { ...computed, cacheStatus: 'BYPASS' }
        }
      })().finally(() => {
        if (inFlight.get(fileKey) === job)
          inFlight.delete(fileKey)
      })

      inFlight.set(fileKey, job)
      return job
    },

    stats() {
      return {
        entries: entries.size,
        totalBytes,
        maxBytes,
      }
    },

    async clear() {
      const paths = Array.from(entries.values(), entry => entry.path)
      entries.clear()
      totalBytes = 0
      await Promise.all(paths.map(path => rm(path, { force: true }).catch(() => {})))
    },
  }
}
