import { requireAdminSession } from '../../../infra/auth/oidc'
import { searchLocations } from '../../../infra/location/geocode'
import { getRuntimeContext } from '../../../infra/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const { config, repo } = await getRuntimeContext()
  requireAdminSession(event, config)

  const query = getQuery(event)
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 100) : ''
  const qLower = q.toLowerCase()

  const { items } = await repo.listPhotos({ limit: 500, offset: 0 })
  const counts = new Map<string, { label: string, count: number }>()
  for (const photo of items) {
    const loc = photo.location?.trim()
    if (!loc)
      continue
    const key = loc.toLowerCase()
    const prev = counts.get(key)
    if (prev)
      prev.count++
    else
      counts.set(key, { label: loc, count: 1 })
  }

  const existing = [...counts.values()]
    .filter(entry => !qLower || entry.label.toLowerCase().includes(qLower))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, 8)

  const existingKeys = new Set(existing.map(entry => entry.label.toLowerCase()))
  const remote = q.length >= 2 ? await searchLocations(q, { limit: 6 }) : []
  const suggestions = remote.filter(item => !existingKeys.has(item.label.toLowerCase()))

  return { existing, suggestions }
})
