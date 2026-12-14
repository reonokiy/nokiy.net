import type { LensfunCameraRecord, LensfunDatabase, LensfunLensRecord } from '../../../scripts/sync-lensfun'
import { normalizeCameraName } from '../../../shared/atproto'
import rawLensfunDb from '../../data/lensfun-db.json'

const db = rawLensfunDb as LensfunDatabase

// Supplement recent smartphones not yet in upstream Lensfun XML
const EXTRA_CAMERAS: readonly LensfunCameraRecord[] = [
  { maker: 'Apple', model: 'iPhone 17 Pro', display: 'iPhone 17 Pro', mount: 'Apple iPhone', aliases: ['Apple iPhone 17 Pro'] },
  { maker: 'Apple', model: 'iPhone 17 Pro Max', display: 'iPhone 17 Pro Max', mount: 'Apple iPhone', aliases: ['Apple iPhone 17 Pro Max'] },
  { maker: 'Apple', model: 'iPhone 16 Pro', display: 'iPhone 16 Pro', mount: 'Apple iPhone', aliases: ['Apple iPhone 16 Pro'] },
  { maker: 'Apple', model: 'iPhone 16 Pro Max', display: 'iPhone 16 Pro Max', mount: 'Apple iPhone', aliases: ['Apple iPhone 16 Pro Max'] },
  { maker: 'Apple', model: 'iPhone 15 Pro', display: 'iPhone 15 Pro', mount: 'Apple iPhone', aliases: ['Apple iPhone 15 Pro'] },
  { maker: 'Apple', model: 'iPhone 15 Pro Max', display: 'iPhone 15 Pro Max', mount: 'Apple iPhone', aliases: ['Apple iPhone 15 Pro Max'] },
  { maker: 'Apple', model: 'iPhone 14 Pro', display: 'iPhone 14 Pro', mount: 'Apple iPhone', aliases: ['Apple iPhone 14 Pro'] },
  { maker: 'Google', model: 'Pixel 9 Pro', display: 'Google Pixel 9 Pro', mount: 'Google Pixel', aliases: ['Pixel 9 Pro'] },
  { maker: 'Google', model: 'Pixel 8 Pro', display: 'Google Pixel 8 Pro', mount: 'Google Pixel', aliases: ['Pixel 8 Pro'] },
  { maker: 'Xiaomi', model: '15 Ultra', display: 'Xiaomi 15 Ultra', mount: 'Xiaomi', aliases: ['15 Ultra'] },
  { maker: 'Xiaomi', model: '14 Ultra', display: 'Xiaomi 14 Ultra', mount: 'Xiaomi', aliases: ['14 Ultra'] },
  { maker: 'vivo', model: 'X200 Pro', display: 'vivo X200 Pro', mount: 'vivo', aliases: ['X200 Pro'] },
  { maker: 'vivo', model: 'X100 Ultra', display: 'vivo X100 Ultra', mount: 'vivo', aliases: ['X100 Ultra'] },
]

export interface GearSearchCandidate {
  label: string
  mount?: string
  detail?: string
  compatible?: boolean
}

function canonicalKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/α/g, 'alpha ')
    .replace(/\bf\/(\d+(?:\.\d+)?)/g, 'f$1')
    .replace(/[^a-z0-9.+-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function compactKey(raw: string): string {
  return canonicalKey(raw).replace(/\s+/g, '')
}

interface GearIndex {
  allCameras: LensfunCameraRecord[]
  cameraByKey: Map<string, LensfunCameraRecord>
  cameraByCompact: Map<string, LensfunCameraRecord>
  lensesByKey: Map<string, LensfunLensRecord[]>
  lensesByCompact: Map<string, LensfunLensRecord[]>
  cameraSearchRows: Array<{ record: LensfunCameraRecord, haystack: string, compact: string }>
  lensSearchRows: Array<{ record: LensfunLensRecord, haystack: string, compact: string }>
}

let cachedIndex: GearIndex | null = null

function getIndex(): GearIndex {
  if (cachedIndex)
    return cachedIndex

  const cameraByKey = new Map<string, LensfunCameraRecord>()
  const cameraByCompact = new Map<string, LensfunCameraRecord>()
  const allCameras: LensfunCameraRecord[] = []
  const seenCam = new Set<string>()

  const registerCameraKey = (raw: string, record: LensfunCameraRecord, overwrite = false) => {
    const k = canonicalKey(raw)
    if (k && (overwrite || !cameraByKey.has(k)))
      cameraByKey.set(k, record)
    const ck = compactKey(raw)
    if (ck && (overwrite || !cameraByCompact.has(ck)))
      cameraByCompact.set(ck, record)
  }

  for (const record of [...db.cameras, ...EXTRA_CAMERAS]) {
    const dedup = record.display.toLowerCase()
    if (seenCam.has(dedup))
      continue
    seenCam.add(dedup)
    allCameras.push(record)

    registerCameraKey(record.display, record, true)
    registerCameraKey(`${record.maker} ${record.model}`, record)
    if (record.model.length >= 3)
      registerCameraKey(record.model, record)

    for (const alias of record.aliases ?? [])
      registerCameraKey(alias, record)

    // Support shorthand Sony Alpha aliases ("Sony A6400" / "A6400" / "Sony α6400" -> "Sony Alpha 6400")
    if (record.maker === 'Sony' && /^Alpha\s+/i.test(record.model)) {
      const rest = record.model.replace(/^Alpha\s+/i, '')
      registerCameraKey(`Sony A${rest}`, record)
      registerCameraKey(`A${rest}`, record)
      registerCameraKey(`Sony α${rest}`, record)
    }
  }

  const lensesByKey = new Map<string, LensfunLensRecord[]>()
  const lensesByCompact = new Map<string, LensfunLensRecord[]>()
  const addLensKey = (raw: string, record: LensfunLensRecord) => {
    const k = canonicalKey(raw)
    if (k) {
      let arr = lensesByKey.get(k)
      if (!arr) {
        arr = []
        lensesByKey.set(k, arr)
      }
      if (!arr.includes(record))
        arr.push(record)
    }
    const ck = compactKey(raw)
    if (ck) {
      let arr = lensesByCompact.get(ck)
      if (!arr) {
        arr = []
        lensesByCompact.set(ck, arr)
      }
      if (!arr.includes(record))
        arr.push(record)
    }
  }

  for (const record of db.lenses) {
    addLensKey(record.display, record)
    addLensKey(record.model, record)
    addLensKey(`${record.maker} ${record.model}`, record)
    for (const alias of record.aliases ?? []) {
      addLensKey(alias, record)
      addLensKey(`${record.maker} ${alias}`, record)
    }
  }

  const cameraSearchRows = allCameras.map((record) => {
    const joined = [record.display, record.maker, record.model, record.mount, ...(record.aliases ?? [])].join(' ')
    return {
      record,
      haystack: canonicalKey(joined),
      compact: compactKey(joined),
    }
  })

  const lensSearchRows = db.lenses.map((record) => {
    const joined = [record.display, record.maker, record.model, record.mount, ...(record.aliases ?? [])].join(' ')
    return {
      record,
      haystack: canonicalKey(joined),
      compact: compactKey(joined),
    }
  })

  cachedIndex = {
    allCameras,
    cameraByKey,
    cameraByCompact,
    lensesByKey,
    lensesByCompact,
    cameraSearchRows,
    lensSearchRows,
  }
  return cachedIndex
}

export function resolveCameraFromLensfun(raw?: string | null): LensfunCameraRecord | undefined {
  if (!raw?.trim())
    return undefined
  const idx = getIndex()
  const key = canonicalKey(raw)
  const exact = idx.cameraByKey.get(key)
  if (exact)
    return exact
  const compact = idx.cameraByCompact.get(compactKey(raw))
  if (compact)
    return compact

  // Retry after stripping corporate/duplicate prefixes via fallback normalizer
  const cleaned = normalizeCameraName(raw)
  if (cleaned && cleaned !== raw) {
    const byClean = idx.cameraByKey.get(canonicalKey(cleaned)) || idx.cameraByCompact.get(compactKey(cleaned))
    if (byClean)
      return byClean
  }
  return undefined
}

export function normalizeCameraWithLensfun(raw?: string | null): string | undefined {
  if (!raw?.trim())
    return undefined
  const match = resolveCameraFromLensfun(raw)
  if (match)
    return match.display
  return normalizeCameraName(raw)
}

export function getCompatibleMountsForCamera(cameraName?: string | null): { mount?: string, compatible: Set<string> } {
  const cam = resolveCameraFromLensfun(cameraName)
  if (!cam?.mount)
    return { compatible: new Set<string>() }
  const compat = new Set<string>([cam.mount])
  for (const m of db.mounts[cam.mount] ?? [])
    compat.add(m)
  return { mount: cam.mount, compatible: compat }
}

export function resolveLensFromLensfun(raw?: string | null, cameraHint?: string | null): LensfunLensRecord | undefined {
  if (!raw?.trim())
    return undefined
  const idx = getIndex()
  const candidates = idx.lensesByKey.get(canonicalKey(raw)) || idx.lensesByCompact.get(compactKey(raw))
  if (!candidates?.length)
    return undefined
  if (candidates.length === 1)
    return candidates[0]

  const { mount, compatible } = getCompatibleMountsForCamera(cameraHint)
  if (mount) {
    const exactMount = candidates.find(c => c.mount === mount)
    if (exactMount)
      return exactMount
    const compatMount = candidates.find(c => compatible.has(c.mount))
    if (compatMount)
      return compatMount
  }
  return candidates[0]
}

export function normalizeLensWithLensfun(raw?: string | null, cameraHint?: string | null): string | undefined {
  const trimmed = raw?.replace(/\s+/g, ' ').trim()
  if (!trimmed)
    return undefined
  const match = resolveLensFromLensfun(trimmed, cameraHint)
  if (match)
    return match.display
  return trimmed
}

export function searchLensfunCameras(rawQuery: string, limit = 10): GearSearchCandidate[] {
  const idx = getIndex()
  const q = canonicalKey(rawQuery)
  const qCompact = compactKey(rawQuery)
  const tokens = q ? q.split(' ').filter(Boolean) : []

  if (!tokens.length) {
    // Show well-known modern cameras when query is empty
    const popular = [
      'Sony Alpha 6400',
      'Sony Alpha 6700',
      'Sony Alpha 7 IV',
      'Sony Alpha 7C II',
      'Fujifilm X100VI',
      'Fujifilm X-T5',
      'Ricoh GR III',
      'Ricoh GR IIIx',
      'Nikon Z f',
      'Canon EOS R5',
      'Leica Q3',
      'iPhone 16 Pro',
    ]
    const list: GearSearchCandidate[] = []
    for (const name of popular) {
      const rec = resolveCameraFromLensfun(name)
      if (rec)
        list.push({ label: rec.display, mount: rec.mount || undefined, detail: rec.aliases?.[0] })
      if (list.length >= limit)
        break
    }
    return list
  }

  const scored: Array<{ score: number, record: LensfunCameraRecord }> = []
  for (const row of idx.cameraSearchRows) {
    const matchesAll = tokens.every(tok => row.haystack.includes(tok)) || (qCompact.length >= 2 && row.compact.includes(qCompact))
    if (!matchesAll)
      continue

    const displayKey = canonicalKey(row.record.display)
    let score = 10
    if (displayKey === q || row.compact === qCompact)
      score = 100
    else if (displayKey.startsWith(q))
      score = 70
    else if (displayKey.includes(q))
      score = 45
    else if (row.record.aliases?.some(a => canonicalKey(a) === q || compactKey(a) === qCompact))
      score = 90
    else if (row.record.aliases?.some(a => canonicalKey(a).includes(q)))
      score = 55

    scored.push({ score, record: row.record })
  }

  scored.sort((a, b) => b.score - a.score || a.record.display.length - b.record.display.length || a.record.display.localeCompare(b.record.display))
  return scored.slice(0, limit).map(({ record }) => ({
    label: record.display,
    mount: record.mount || undefined,
    detail: record.aliases?.[0],
  }))
}

export function searchLensfunLenses(
  rawQuery: string,
  options: { camera?: string, limit?: number } = {},
): { resolvedMount?: string, results: GearSearchCandidate[] } {
  const idx = getIndex()
  const limit = Math.min(Math.max(options.limit ?? 12, 1), 30)
  const { mount: primaryMount, compatible } = getCompatibleMountsForCamera(options.camera)
  const q = canonicalKey(rawQuery)
  const qCompact = compactKey(rawQuery)
  const tokens = q ? q.split(' ').filter(Boolean) : []

  const scored: Array<{ score: number, compatible: boolean, record: LensfunLensRecord }> = []
  for (const row of idx.lensSearchRows) {
    const isExactMount = Boolean(primaryMount && row.record.mount === primaryMount)
    const isCompatMount = Boolean(primaryMount && compatible.has(row.record.mount))

    if (!tokens.length) {
      // Without a query, show native-mount lenses for the selected camera first
      if (primaryMount && !isExactMount)
        continue
      scored.push({
        score: isExactMount ? 50 : 10,
        compatible: isExactMount,
        record: row.record,
      })
      continue
    }

    const matchesAll = tokens.every(tok => row.haystack.includes(tok)) || (qCompact.length >= 2 && row.compact.includes(qCompact))
    if (!matchesAll)
      continue

    const displayKey = canonicalKey(row.record.display)
    let score = 10
    if (displayKey === q || row.compact === qCompact)
      score = 100
    else if (displayKey.startsWith(q))
      score = 70
    else if (displayKey.includes(q))
      score = 45

    if (isExactMount)
      score += 40
    else if (isCompatMount)
      score += 15

    scored.push({ score, compatible: isExactMount || isCompatMount, record: row.record })
  }

  scored.sort((a, b) => b.score - a.score || a.record.display.length - b.record.display.length || a.record.display.localeCompare(b.record.display))

  const deduped: GearSearchCandidate[] = []
  const seen = new Set<string>()
  for (const item of scored) {
    const key = `${item.record.display.toLowerCase()}::${item.record.mount.toLowerCase()}`
    if (seen.has(key))
      continue
    seen.add(key)
    deduped.push({
      label: item.record.display,
      mount: item.record.mount || undefined,
      compatible: item.compatible,
    })
    if (deduped.length >= limit)
      break
  }

  return {
    ...(primaryMount ? { resolvedMount: primaryMount } : {}),
    results: deduped,
  }
}

export function getLensfunStats() {
  return {
    mounts: Object.keys(db.mounts).length,
    cameras: db.cameras.length,
    lenses: db.lenses.length,
  }
}
