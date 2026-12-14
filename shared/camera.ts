const ROMAN_NUMERALS: Record<string, string> = {
  1: '',
  2: 'II',
  3: 'III',
  4: 'IV',
  5: 'V',
  6: 'VI',
  7: 'VII',
}

function toRomanSuffix(numStr?: string): string {
  if (!numStr)
    return ''
  const roman = ROMAN_NUMERALS[numStr]
  return roman ? ` ${roman}` : ''
}

/**
 * Fallback normalizer for EXIF Make/Model camera strings not present in Lensfun's database.
 * Strips verbose corporate prefixes, deduplicates repeated brand tokens, and formats common model codes.
 */
export function normalizeCameraName(raw?: string | null): string | undefined {
  if (!raw)
    return undefined
  let s = raw.replace(/\s+/g, ' ').trim()
  if (!s)
    return undefined

  s = s
    .replace(/^NIKON CORPORATION\s+/i, 'Nikon ')
    .replace(/^RICOH IMAGING COMPANY,?\s*LTD\.?\s+/i, 'Ricoh ')
    .replace(/^LEICA CAMERA AG\s+/i, 'Leica ')
    .replace(/^OLYMPUS IMAGING CORP\.?\s+/i, 'Olympus ')
    .replace(/^OLYMPUS CORPORATION\s+/i, 'Olympus ')
    .replace(/^OM Digital Solutions\s+/i, 'OM System ')
    .replace(/^EASTMAN KODAK COMPANY\s+/i, 'Kodak ')
    .replace(/^SIGMA CORPORATION\s+/i, 'Sigma ')
    .replace(/^HASSELBLAD\s+/i, 'Hasselblad ')
    .replace(/^FUJIFILM\s+/i, 'Fujifilm ')
    .replace(/^PANASONIC\s+/i, 'Panasonic ')
    .replace(/^CANON\s+/i, 'Canon ')
    .replace(/^SONY\s+/i, 'Sony ')
    .replace(/^APPLE\s+/i, 'Apple ')
    .replace(/^GOOGLE\s+/i, 'Google ')
    .replace(/^XIAOMI\s+/i, 'Xiaomi ')
    .replace(/^DJI\s+/i, 'DJI ')

  s = s.replace(/^(Nikon|Ricoh|Leica|Canon|Sony|Fujifilm|Olympus|Panasonic|Hasselblad|Sigma|Apple|Google|Xiaomi|DJI)\s+\1\s+/i, '$1 ')

  const appleMatch = s.match(/^Apple\s+(iPhone|iPad)(.*)$/i)
  if (appleMatch)
    return `${appleMatch[1]!.toLowerCase() === 'iphone' ? 'iPhone' : 'iPad'}${appleMatch[2]}`.trim()

  const sonyIlce = s.match(/^(?:Sony\s+)?ILCE-([A-Z0-9-]+)$/i)
  if (sonyIlce) {
    const code = sonyIlce[1]!.toUpperCase()
    if (/^6\d{3}$/.test(code))
      return `Sony Alpha ${code}`
    if (code === '7C')
      return 'Sony Alpha 7C'
    if (code === '7CM2')
      return 'Sony Alpha 7C II'
    if (code === '7CR')
      return 'Sony Alpha 7CR'
    if (code === '7')
      return 'Sony Alpha 7'
    const a7m = code.match(/^7M(\d)$/)
    if (a7m)
      return `Sony Alpha 7${toRomanSuffix(a7m[1])}`
    if (code === '7R')
      return 'Sony Alpha 7R'
    const a7rm = code.match(/^7RM(\d)A?$/)
    if (a7rm)
      return `Sony Alpha 7R${toRomanSuffix(a7rm[1])}`
    if (code === '7S')
      return 'Sony Alpha 7S'
    const a7sm = code.match(/^7SM(\d)$/)
    if (a7sm)
      return `Sony Alpha 7S${toRomanSuffix(a7sm[1])}`
    if (code === '9')
      return 'Sony Alpha 9'
    const a9m = code.match(/^9M(\d)$/)
    if (a9m)
      return `Sony Alpha 9${toRomanSuffix(a9m[1])}`
    if (code === '1')
      return 'Sony Alpha 1'
    const a1m = code.match(/^1M(\d)$/)
    if (a1m)
      return `Sony Alpha 1${toRomanSuffix(a1m[1])}`
    return `Sony ${code}`
  }

  const sonyRx = s.match(/^(?:Sony\s+)?DSC-RX(\d+)(R)?(?:M(\d))?$/i)
  if (sonyRx)
    return `Sony RX${sonyRx[1]}${sonyRx[2] ? 'R' : ''}${toRomanSuffix(sonyRx[3])}`

  const sonyZv = s.match(/^(?:Sony\s+)?(ZV-[A-Z0-9]+?)(?:M(\d))?$/i)
  if (sonyZv)
    return `Sony ${sonyZv[1]!.toUpperCase()}${toRomanSuffix(sonyZv[2])}`

  const nikonZ = s.match(/^Nikon\s+Z\s*(\d+|f|fc)(?:_(\d))?$/i)
  if (nikonZ) {
    const model = nikonZ[1]!.toLowerCase() === 'fc' ? 'fc' : nikonZ[1]!.toLowerCase() === 'f' ? 'f' : nikonZ[1]!
    return `Nikon Z ${model}${toRomanSuffix(nikonZ[2])}`
  }

  return s
}
