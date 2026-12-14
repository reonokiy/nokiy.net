import { requireAdminSession } from '../../../infra/auth/oidc'
import {
  normalizeCameraWithLensfun,
  normalizeLensWithLensfun,
  searchLensfunCameras,
  searchLensfunLenses,
} from '../../../infra/gear/lensfun'
import { getRuntimeContext } from '../../../infra/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const { config, repo } = await getRuntimeContext()
  requireAdminSession(event, config)

  const query = getQuery(event)
  const type = query.type === 'lens' ? 'lens' : 'camera'
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 120) : ''
  const cameraHint = typeof query.camera === 'string' ? query.camera.trim().slice(0, 120) : ''
  const qLower = q.toLowerCase()

  const { items } = await repo.listPhotos({ limit: 500, offset: 0 })
  const counts = new Map<string, { label: string, count: number }>()
  for (const photo of items) {
    const raw = type === 'lens'
      ? (photo.lens || photo.exif.lens)?.trim()
      : (photo.camera || photo.exif.camera)?.trim()
    if (!raw)
      continue
    const key = raw.toLowerCase()
    const prev = counts.get(key)
    if (prev)
      prev.count++
    else
      counts.set(key, { label: raw, count: 1 })
  }

  const normalizedQuery = type === 'lens'
    ? normalizeLensWithLensfun(q, cameraHint)
    : normalizeCameraWithLensfun(q)

  const suggested = q && normalizedQuery && normalizedQuery !== q
    ? { label: normalizedQuery, detail: `Matches "${q}"` }
    : null

  const existing = [...counts.values()]
    .filter((entry) => {
      if (!qLower)
        return true
      if (entry.label.toLowerCase().includes(qLower))
        return true
      return Boolean(normalizedQuery && entry.label.toLowerCase().includes(normalizedQuery.toLowerCase()))
    })
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, 8)

  const takenKeys = new Set<string>([
    ...existing.map(entry => entry.label.toLowerCase()),
    ...(suggested ? [suggested.label.toLowerCase()] : []),
  ])

  if (type === 'lens') {
    const { resolvedMount, results } = searchLensfunLenses(q, { camera: cameraHint, limit: 14 })
    const catalog = results.filter(item => !takenKeys.has(item.label.toLowerCase())).slice(0, 10)
    return {
      type,
      ...(resolvedMount ? { resolvedMount } : {}),
      suggested,
      existing,
      catalog,
    }
  }

  const results = searchLensfunCameras(q, 14)
  const catalog = results.filter(item => !takenKeys.has(item.label.toLowerCase())).slice(0, 10)
  return {
    type,
    suggested,
    existing,
    catalog,
  }
})
