import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const LENSFUN_TARBALL_URL = 'https://codeload.github.com/lensfun/lensfun/tar.gz/refs/heads/master'
const OUTPUT_PATH = resolve(import.meta.dirname, '../server/data/lensfun-db.json')

export interface LensfunCameraRecord {
  maker: string
  model: string
  display: string
  mount: string
  crop?: number
  aliases?: string[]
}

export interface LensfunLensRecord {
  maker: string
  model: string
  display: string
  mount: string
  aliases?: string[]
}

export interface LensfunDatabase {
  source: string
  license: string
  generatedAt: string
  mounts: Record<string, string[]>
  cameras: LensfunCameraRecord[]
  lenses: LensfunLensRecord[]
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, '\'')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/\s+/g, ' ')
    .trim()
}

function extractTags(block: string, tagName: string): Array<{ lang?: string, text: string }> {
  const results: Array<{ lang?: string, text: string }> = []
  const re = new RegExp(`<${tagName}(\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'gi')
  for (const m of block.matchAll(re)) {
    const attrStr = m[1] || ''
    const langMatch = attrStr.match(/\blang=["']([^"']+)["']/i)
    const text = decodeXmlEntities(m[2] || '')
    if (text)
      results.push({ lang: langMatch?.[1]?.toLowerCase(), text })
  }
  return results
}

function cleanMakerName(raw: string): string {
  const s = raw.trim()
  const map: Record<string, string> = {
    'NIKON CORPORATION': 'Nikon',
    'NIKON': 'Nikon',
    'SONY': 'Sony',
    'CANON': 'Canon',
    'FUJIFILM': 'Fujifilm',
    'RICOH IMAGING COMPANY, LTD.': 'Ricoh',
    'RICOH': 'Ricoh',
    'LEICA CAMERA AG': 'Leica',
    'LEICA': 'Leica',
    'OLYMPUS CORPORATION': 'Olympus',
    'OLYMPUS IMAGING CORP.': 'Olympus',
    'OLYMPUS': 'Olympus',
    'OM DIGITAL SOLUTIONS': 'OM System',
    'PANASONIC': 'Panasonic',
    'HASSELBLAD': 'Hasselblad',
    'SIGMA': 'Sigma',
    'TAMRON': 'Tamron',
    'SAMYANG': 'Samyang',
    'TOKINA': 'Tokina',
    'ZEISS': 'Zeiss',
    'CARL ZEISS': 'Zeiss',
    'VOIGTLANDER': 'Voigtländer',
    'PENTAX': 'Pentax',
    'SAMSUNG': 'Samsung',
    'APPLE': 'Apple',
    'GOOGLE': 'Google',
    'XIAOMI': 'Xiaomi',
    'DJI': 'DJI',
    'GOPRO': 'GoPro',
    'VILTROX': 'Viltrox',
    'TTARTISAN': 'TTArtisan',
    '7ARTISANS': '7Artisans',
    'LAOWA': 'Laowa',
    'VENUS OPTICS': 'Laowa',
  }
  return map[s.toUpperCase()] ?? s
}

function buildDisplayName(maker: string, model: string): string {
  const cleanMaker = cleanMakerName(maker)
  const cleanModel = model.trim()
  if (!cleanModel)
    return cleanMaker
  if (cleanMaker.toLowerCase() === 'generic' || cleanMaker.toLowerCase() === 'unknown')
    return cleanModel
  if (cleanModel.toLowerCase().startsWith(cleanMaker.toLowerCase()))
    return cleanModel
  // Apple iPhone / iPad display cleanly without "Apple " prefix
  if (cleanMaker === 'Apple' && /^(?:iPhone|iPad)\b/i.test(cleanModel))
    return cleanModel
  return `${cleanMaker} ${cleanModel}`
}

function parseLensfunXmlFiles(xmlContents: string[]): Omit<LensfunDatabase, 'source' | 'license' | 'generatedAt'> {
  const mountsMap = new Map<string, Set<string>>()
  const cameraMap = new Map<string, LensfunCameraRecord>()
  const lensMap = new Map<string, LensfunLensRecord>()

  for (const rawXml of xmlContents) {
    // Strip XML comments
    const xml = rawXml.replace(/<!--[\s\S]*?-->/g, '')

    // Parse <mount>
    const mountRe = /<mount>([\s\S]*?)<\/mount>/gi
    for (const mm of xml.matchAll(mountRe)) {
      const block = mm[1]!
      const name = extractTags(block, 'name')[0]?.text
      if (!name)
        continue
      let set = mountsMap.get(name)
      if (!set) {
        set = new Set<string>()
        mountsMap.set(name, set)
      }
      for (const compat of extractTags(block, 'compat'))
        set.add(compat.text)
    }

    // Parse <camera>
    const camRe = /<camera>([\s\S]*?)<\/camera>/gi
    for (const cm of xml.matchAll(camRe)) {
      const block = cm[1]!
      const makers = extractTags(block, 'maker')
      const models = extractTags(block, 'model')
      const mount = extractTags(block, 'mount')[0]?.text || ''
      const cropRaw = extractTags(block, 'cropfactor')[0]?.text
      const variant = extractTags(block, 'variant')[0]?.text

      const rawMaker = makers.find(t => !t.lang)?.text || makers[0]?.text
      const enMaker = makers.find(t => t.lang === 'en')?.text || rawMaker
      const rawModel = models.find(t => !t.lang)?.text || models[0]?.text
      const enModel = models.find(t => t.lang === 'en')?.text || rawModel
      if (!rawMaker || !rawModel || !enMaker || !enModel)
        continue
      // Skip synthetic aspect-ratio/crop sub-variants of the same body
      if (variant)
        continue

      const cleanMaker = cleanMakerName(enMaker)
      const display = buildDisplayName(cleanMaker, enModel)
      const key = `${cleanMaker.toLowerCase()}::${enModel.toLowerCase()}`

      const aliases = new Set<string>()
      for (const mk of makers) {
        for (const md of models) {
          const full = `${mk.text} ${md.text}`.trim()
          if (full.toLowerCase() !== display.toLowerCase())
            aliases.add(full)
          if (md.text.toLowerCase() !== display.toLowerCase() && md.text.toLowerCase() !== enModel.toLowerCase())
            aliases.add(md.text)
        }
      }
      if (rawModel.toLowerCase() !== enModel.toLowerCase() && rawModel.toLowerCase() !== display.toLowerCase())
        aliases.add(rawModel)

      const crop = cropRaw ? Number.parseFloat(cropRaw) : undefined
      const existing = cameraMap.get(key)
      if (existing) {
        const merged = new Set([...(existing.aliases ?? []), ...aliases])
        if (merged.size)
          existing.aliases = [...merged].sort()
      }
      else {
        cameraMap.set(key, {
          maker: cleanMaker,
          model: enModel,
          display,
          mount,
          ...(crop && Number.isFinite(crop) ? { crop: Math.round(crop * 1000) / 1000 } : {}),
          ...(aliases.size ? { aliases: [...aliases].sort() } : {}),
        })
      }
    }

    // Parse <lens>
    const lensRe = /<lens>([\s\S]*?)<\/lens>/gi
    for (const lm of xml.matchAll(lensRe)) {
      const block = lm[1]!
      const makers = extractTags(block, 'maker')
      const models = extractTags(block, 'model')
      const mount = extractTags(block, 'mount')[0]?.text || ''

      const rawMaker = makers.find(t => !t.lang)?.text || makers[0]?.text
      const enMaker = makers.find(t => t.lang === 'en')?.text || rawMaker
      const rawModel = models.find(t => !t.lang)?.text || models[0]?.text
      const enModel = models.find(t => t.lang === 'en')?.text || rawModel
      if (!rawMaker || !rawModel || !enMaker || !enModel)
        continue
      // Skip fixed-lens compact "Standard" entries and generic placeholders
      if (/^standard$/i.test(enModel) || /^generic$/i.test(enMaker) || /\bcompatible\b/i.test(enModel))
        continue

      const cleanMaker = cleanMakerName(enMaker)
      const display = buildDisplayName(cleanMaker, enModel)
      const key = `${display.toLowerCase()}::${mount.toLowerCase()}`

      const aliases = new Set<string>()
      for (const md of models) {
        if (md.text.toLowerCase() !== enModel.toLowerCase() && md.text.toLowerCase() !== display.toLowerCase())
          aliases.add(md.text)
      }
      if (rawModel.toLowerCase() !== display.toLowerCase())
        aliases.add(rawModel)

      const existing = lensMap.get(key)
      if (existing) {
        const merged = new Set([...(existing.aliases ?? []), ...aliases])
        if (merged.size)
          existing.aliases = [...merged].sort()
      }
      else {
        lensMap.set(key, {
          maker: cleanMaker,
          model: enModel,
          display,
          mount,
          ...(aliases.size ? { aliases: [...aliases].sort() } : {}),
        })
      }
    }
  }

  const mounts: Record<string, string[]> = {}
  for (const [name, compats] of [...mountsMap.entries()].sort((a, b) => a[0].localeCompare(b[0])))
    mounts[name] = [...compats].sort()

  const cameras = [...cameraMap.values()].sort((a, b) => a.display.localeCompare(b.display))
  const lenses = [...lensMap.values()].sort((a, b) => a.display.localeCompare(b.display) || a.mount.localeCompare(b.mount))

  return { mounts, cameras, lenses }
}

async function main() {
  const workDir = await mkdtemp(join(tmpdir(), 'lensfun-sync-'))
  try {
    const tarPath = join(workDir, 'lensfun.tar.gz')
    process.stdout.write(`Downloading Lensfun database from ${LENSFUN_TARBALL_URL}...\n`)
    const res = await fetch(LENSFUN_TARBALL_URL, {
      headers: { 'User-Agent': 'nokiy.net/1.0 (+https://nokiy.net)' },
      signal: AbortSignal.timeout(60_000),
    })
    if (!res.ok)
      throw new Error(`Failed to download Lensfun tarball: HTTP ${res.status}`)
    await writeFile(tarPath, Buffer.from(await res.arrayBuffer()))

    execFileSync('tar', ['-xzf', tarPath, '-C', workDir])
    const entries = await readdir(workDir)
    const extractedRoot = entries.find(name => name.startsWith('lensfun-'))
    if (!extractedRoot)
      throw new Error('Could not locate extracted lensfun directory')

    const dbDir = join(workDir, extractedRoot, 'data', 'db')
    const xmlFiles = (await readdir(dbDir)).filter(f => f.endsWith('.xml')).sort()
    const xmlContents = await Promise.all(xmlFiles.map(f => readFile(join(dbDir, f), 'utf8')))

    const parsed = parseLensfunXmlFiles(xmlContents)
    const payload: LensfunDatabase = {
      source: 'https://github.com/lensfun/lensfun (data/db/*.xml)',
      license: 'CC-BY-SA-3.0',
      generatedAt: new Date().toISOString(),
      ...parsed,
    }

    await mkdir(resolve(OUTPUT_PATH, '..'), { recursive: true })
    await writeFile(OUTPUT_PATH, `${JSON.stringify(payload)}\n`, 'utf8')
    process.stdout.write(
      `Wrote ${OUTPUT_PATH}: ${Object.keys(payload.mounts).length} mounts, ${payload.cameras.length} cameras, ${payload.lenses.length} lenses (from ${xmlFiles.length} XML files)\n`,
    )
  }
  finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
