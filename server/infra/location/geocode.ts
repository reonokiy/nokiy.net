export interface LocationSuggestion {
  label: string
  detail?: string
}

interface NominatimAddress {
  tourism?: string
  historic?: string
  leisure?: string
  natural?: string
  peak?: string
  park?: string
  attraction?: string
  neighbourhood?: string
  suburb?: string
  city_district?: string
  quarter?: string
  borough?: string
  city?: string
  town?: string
  village?: string
  municipality?: string
  county?: string
  state?: string
  province?: string
  region?: string
  country?: string
}

interface NominatimItem {
  name?: string
  display_name?: string
  type?: string
  category?: string
  addresstype?: string
  address?: NominatimAddress
}

const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org'
const USER_AGENT = 'nokiy.net/1.0 (+https://nokiy.net)'
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000
const SEARCH_CACHE_MAX = 128

const searchCache = new Map<string, { expiresAt: number, results: LocationSuggestion[] }>()

function pushUniquePart(parts: string[], candidate?: string) {
  const clean = candidate?.trim()
  if (!clean)
    return
  const lower = clean.toLowerCase()
  if (parts.some(p => p.toLowerCase() === lower))
    return
  parts.push(clean)
}

export function formatNominatimLocation(item: NominatimItem): LocationSuggestion | null {
  const addr = item.address
  if (!addr) {
    const fallback = item.display_name?.split(',').map(s => s.trim()).filter(Boolean).slice(0, 2).join(', ')
    return fallback ? { label: fallback } : null
  }

  const locality = addr.city || addr.town || addr.village || addr.municipality
  const region = addr.state || addr.province || addr.region || addr.county
  const country = addr.country

  // Include a specific landmark/district only when the result itself is a finer-grained place
  const specific = item.addresstype && ['tourism', 'historic', 'leisure', 'natural', 'peak', 'park', 'attraction', 'suburb', 'borough', 'city_district', 'quarter', 'neighbourhood'].includes(item.addresstype)
    ? (item.name || addr.tourism || addr.attraction || addr.park || addr.natural || addr.suburb || addr.borough || addr.city_district)
    : undefined

  const parts: string[] = []
  if (specific)
    pushUniquePart(parts, specific)
  if (locality)
    pushUniquePart(parts, locality)
  else if (region)
    pushUniquePart(parts, region)
  if (country)
    pushUniquePart(parts, country)

  if (!parts.length) {
    const fallback = item.display_name?.split(',').map(s => s.trim()).filter(Boolean).slice(0, 2).join(', ')
    if (!fallback)
      return null
    return { label: fallback }
  }

  const label = parts.join(', ').slice(0, 128)
  const detail = item.display_name && item.display_name.trim() !== label
    ? item.display_name.trim().slice(0, 180)
    : undefined
  return {
    label,
    ...(detail ? { detail } : {}),
  }
}

function getCachedSearch(key: string): LocationSuggestion[] | undefined {
  const entry = searchCache.get(key)
  if (!entry)
    return undefined
  if (Date.now() > entry.expiresAt) {
    searchCache.delete(key)
    return undefined
  }
  return entry.results
}

function setCachedSearch(key: string, results: LocationSuggestion[]) {
  if (searchCache.has(key))
    searchCache.delete(key)
  searchCache.set(key, { expiresAt: Date.now() + SEARCH_CACHE_TTL_MS, results })
  if (searchCache.size > SEARCH_CACHE_MAX) {
    const oldest = searchCache.keys().next().value
    if (oldest !== undefined)
      searchCache.delete(oldest)
  }
}

export async function searchLocations(
  rawQuery: string,
  options: { limit?: number, fetchImpl?: typeof fetch } = {},
): Promise<LocationSuggestion[]> {
  const q = rawQuery.trim()
  if (q.length < 2)
    return []

  const limit = Math.min(Math.max(options.limit ?? 6, 1), 10)
  const cacheKey = `${limit}:${q.toLowerCase()}`
  if (!options.fetchImpl) {
    const cached = getCachedSearch(cacheKey)
    if (cached)
      return cached
  }

  const fetchFn = options.fetchImpl ?? fetch
  const url = `${NOMINATIM_BASE}/search?format=jsonv2&addressdetails=1&limit=${limit}&q=${encodeURIComponent(q)}`
  try {
    const res = await fetchFn(url, {
      headers: {
        'Accept': 'application/json',
        'Accept-Language': 'en,zh;q=0.8',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(4500),
    })
    if (!res.ok)
      return []
    const items = await res.json() as NominatimItem[]
    if (!Array.isArray(items))
      return []

    const deduped: LocationSuggestion[] = []
    const seen = new Set<string>()
    for (const item of items) {
      const formatted = formatNominatimLocation(item)
      if (!formatted)
        continue
      const key = formatted.label.toLowerCase()
      if (seen.has(key))
        continue
      seen.add(key)
      deduped.push(formatted)
    }

    if (!options.fetchImpl)
      setCachedSearch(cacheKey, deduped)
    return deduped
  }
  catch {
    return []
  }
}

export async function reverseGeocodeLocation(
  lat: number,
  lng: number,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<string | undefined> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
    return undefined

  const fetchFn = options.fetchImpl ?? fetch
  const url = `${NOMINATIM_BASE}/reverse?format=jsonv2&addressdetails=1&zoom=10&lat=${encodeURIComponent(lat.toFixed(5))}&lon=${encodeURIComponent(lng.toFixed(5))}`
  try {
    const res = await fetchFn(url, {
      headers: {
        'Accept': 'application/json',
        'Accept-Language': 'en,zh;q=0.8',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(3500),
    })
    if (!res.ok)
      return undefined
    const item = await res.json() as NominatimItem
    return formatNominatimLocation(item)?.label
  }
  catch {
    return undefined
  }
}
