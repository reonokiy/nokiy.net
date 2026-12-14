export type ExposureFieldKind = 'focal' | 'aperture' | 'shutter' | 'iso'

export interface ExposurePreset {
  /** Canonical stored value in PhotoExif (e.g. "35mm", "1.8", "1/4000", "400") */
  value: string
  /** Compact dial label (e.g. "35", "1.8", "1/4000", "400") */
  label: string
  /** Full human readout in dial header (e.g. "35mm", "f/1.8", "1/4000s", "ISO 400") */
  readout: string
  /** Major stop renders a taller tick mark and persistent label on the ruler */
  major: boolean
  /** Numeric sort/step key (mm, f-number, exposure seconds, ISO) */
  numeric: number
}

export interface LensExposureHints {
  focalMin?: number
  focalMax?: number
  maxAperture?: number
}

const MAJOR_FOCALS = new Set([14, 24, 35, 50, 85, 135, 200, 400])

export const FOCAL_PRESETS: readonly ExposurePreset[] = [
  14,
  16,
  20,
  24,
  28,
  35,
  40,
  50,
  56,
  70,
  85,
  105,
  135,
  200,
  300,
  400,
].map(mm => ({
  value: `${mm}mm`,
  label: String(mm),
  readout: `${mm}mm`,
  major: MAJOR_FOCALS.has(mm),
  numeric: mm,
}))

const MAJOR_APERTURES = new Set(['1.4', '2', '2.8', '4', '5.6', '8', '11', '16', '22'])

export const APERTURE_PRESETS: readonly ExposurePreset[] = [
  '1.2',
  '1.4',
  '1.8',
  '2',
  '2.2',
  '2.5',
  '2.8',
  '3.2',
  '3.5',
  '4',
  '4.5',
  '5.6',
  '6.3',
  '7.1',
  '8',
  '9',
  '11',
  '13',
  '16',
  '22',
].map(f => ({
  value: f,
  label: f,
  readout: `f/${f}`,
  major: MAJOR_APERTURES.has(f),
  numeric: Number.parseFloat(f),
}))

export const SHUTTER_PRESETS: readonly ExposurePreset[] = [
  { value: '1/8000', label: '1/8000', readout: '1/8000s', major: true, numeric: 1 / 8000 },
  { value: '1/4000', label: '1/4000', readout: '1/4000s', major: false, numeric: 1 / 4000 },
  { value: '1/2000', label: '1/2000', readout: '1/2000s', major: true, numeric: 1 / 2000 },
  { value: '1/1000', label: '1/1000', readout: '1/1000s', major: false, numeric: 1 / 1000 },
  { value: '1/500', label: '1/500', readout: '1/500s', major: true, numeric: 1 / 500 },
  { value: '1/250', label: '1/250', readout: '1/250s', major: false, numeric: 1 / 250 },
  { value: '1/125', label: '1/125', readout: '1/125s', major: true, numeric: 1 / 125 },
  { value: '1/60', label: '1/60', readout: '1/60s', major: false, numeric: 1 / 60 },
  { value: '1/30', label: '1/30', readout: '1/30s', major: true, numeric: 1 / 30 },
  { value: '1/15', label: '1/15', readout: '1/15s', major: false, numeric: 1 / 15 },
  { value: '1/8', label: '1/8', readout: '1/8s', major: true, numeric: 1 / 8 },
  { value: '1/4', label: '1/4', readout: '1/4s', major: false, numeric: 1 / 4 },
  { value: '1/2', label: '1/2', readout: '1/2s', major: true, numeric: 0.5 },
  { value: '1s', label: '1s', readout: '1s', major: false, numeric: 1 },
  { value: '2s', label: '2s', readout: '2s', major: true, numeric: 2 },
  { value: '4s', label: '4s', readout: '4s', major: false, numeric: 4 },
  { value: '8s', label: '8s', readout: '8s', major: true, numeric: 8 },
  { value: '15s', label: '15s', readout: '15s', major: false, numeric: 15 },
  { value: '30s', label: '30s', readout: '30s', major: true, numeric: 30 },
]

const MAJOR_ISOS = new Set([50, 100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600])

export const ISO_PRESETS: readonly ExposurePreset[] = [
  50,
  64,
  80,
  100,
  125,
  160,
  200,
  250,
  320,
  400,
  500,
  640,
  800,
  1000,
  1250,
  1600,
  2000,
  2500,
  3200,
  6400,
  12800,
  25600,
].map(iso => ({
  value: String(iso),
  label: iso >= 10000 ? `${Math.round(iso / 1000)}k` : String(iso),
  readout: `ISO ${iso}`,
  major: MAJOR_ISOS.has(iso),
  numeric: iso,
}))

export function getExposurePresets(kind: ExposureFieldKind): readonly ExposurePreset[] {
  switch (kind) {
    case 'focal':
      return FOCAL_PRESETS
    case 'aperture':
      return APERTURE_PRESETS
    case 'shutter':
      return SHUTTER_PRESETS
    case 'iso':
      return ISO_PRESETS
  }
}

export function getDefaultExposureIndex(kind: ExposureFieldKind): number {
  const presets = getExposurePresets(kind)
  const target: Record<ExposureFieldKind, string> = {
    focal: '35mm',
    aperture: '2.8',
    shutter: '1/250',
    iso: '100',
  }
  const idx = presets.findIndex(p => p.value === target[kind])
  return idx >= 0 ? idx : 0
}

/** Parse focal range and max aperture hints from a lens label like "Sony FE 24-70mm f/2.8 GM II". */
export function extractLensExposureHints(lens?: string): LensExposureHints {
  const text = lens?.trim()
  if (!text)
    return {}

  const hints: LensExposureHints = {}

  const zoomMatch = text.match(/\b(\d{1,3}(?:\.\d+)?)\s*[-–]\s*(\d{1,4}(?:\.\d+)?)\s*mm\b/i)
  if (zoomMatch) {
    const min = Number.parseFloat(zoomMatch[1]!)
    const max = Number.parseFloat(zoomMatch[2]!)
    if (Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min) {
      hints.focalMin = min
      hints.focalMax = max
    }
  }
  else {
    const primeMatch = text.match(/\b(\d{1,4}(?:\.\d+)?)\s*mm\b/i)
    if (primeMatch) {
      const mm = Number.parseFloat(primeMatch[1]!)
      if (Number.isFinite(mm) && mm > 0) {
        hints.focalMin = mm
        hints.focalMax = mm
      }
    }
  }

  const apertureMatch = text.match(/(?:^|\s)f\/?\s*(\d+(?:\.\d+)?)/i)
  if (apertureMatch) {
    const f = Number.parseFloat(apertureMatch[1]!)
    if (Number.isFinite(f) && f >= 0.7 && f <= 64)
      hints.maxAperture = f
  }

  return hints
}

/** Strip redundant units for clean editing inside an adorned input (e.g. "35 mm" -> "35", "f/1.8" -> "1.8"). */
export function formatExposureForInput(kind: ExposureFieldKind, raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed)
    return ''

  switch (kind) {
    case 'focal':
      return trimmed.replace(/\s*mm$/i, '').trim()
    case 'aperture':
      return trimmed.replace(/^f\/?\s*/i, '').trim()
    case 'shutter':
      return trimmed.replace(/\s*s(?:ec)?$/i, '').trim()
    case 'iso':
      return trimmed.replace(/^iso\s*/i, '').trim()
  }
}

/** Format any stored or custom value into a crisp display readout for the dial header. */
export function formatExposureReadout(kind: ExposureFieldKind, raw: string): string {
  const core = formatExposureForInput(kind, raw)
  if (!core)
    return ''
  switch (kind) {
    case 'focal':
      return `${core}mm`
    case 'aperture':
      return `f/${core}`
    case 'shutter':
      return `${core}s`
    case 'iso':
      return `ISO ${core}`
  }
}

/** Normalize user input back into the canonical PhotoExif storage format. */
export function normalizeExposureValue(kind: ExposureFieldKind, raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed)
    return ''

  switch (kind) {
    case 'focal': {
      const core = trimmed.replace(/\s*mm$/i, '').trim()
      if (!core)
        return ''
      if (/^\d+(?:\.\d+)?$/.test(core)) {
        const num = Number.parseFloat(core)
        return num > 0 ? `${trimNumericDecimals(num)}mm` : ''
      }
      return /mm$/i.test(trimmed) ? trimmed.replace(/\s+mm$/i, 'mm') : `${core}mm`
    }
    case 'aperture': {
      const core = trimmed.replace(/^f\/?\s*/i, '').trim()
      if (!core)
        return ''
      if (/^\d+(?:\.\d+)?$/.test(core)) {
        const num = Number.parseFloat(core)
        return num > 0 ? trimNumericDecimals(num) : ''
      }
      return core
    }
    case 'shutter': {
      const core = trimmed.replace(/\s*s(?:ec)?$/i, '').trim()
      if (!core)
        return ''
      const frac = core.match(/^1\s*\/\s*(\d+(?:\.\d+)?)$/)
      if (frac) {
        const denom = Number.parseFloat(frac[1]!)
        return denom > 0 ? `1/${trimNumericDecimals(denom)}` : ''
      }
      if (/^\d+(?:\.\d+)?$/.test(core)) {
        const secs = Number.parseFloat(core)
        if (secs <= 0)
          return ''
        return `${trimNumericDecimals(secs)}s`
      }
      return core
    }
    case 'iso': {
      const digits = trimmed.replace(/^iso\s*/i, '').replace(/\D/g, '')
      if (!digits)
        return ''
      const num = Number.parseInt(digits, 10)
      return num > 0 ? String(num) : ''
    }
  }
}

function trimNumericDecimals(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)))
}

export function parseExposureNumeric(kind: ExposureFieldKind, raw: string): number | null {
  const core = formatExposureForInput(kind, raw)
  if (!core)
    return null
  if (kind === 'shutter') {
    const frac = core.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/)
    if (frac) {
      const num = Number.parseFloat(frac[1]!)
      const den = Number.parseFloat(frac[2]!)
      return den > 0 ? num / den : null
    }
  }
  const n = Number.parseFloat(core)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Find fractional position (in [0, presets.length - 1]) along the logarithmic stop scale. */
export function findExposureDialPosition(kind: ExposureFieldKind, raw: string): number {
  const presets = getExposurePresets(kind)
  const num = parseExposureNumeric(kind, raw)
  if (num == null)
    return getDefaultExposureIndex(kind)

  if (num <= presets[0]!.numeric)
    return 0
  const lastIdx = presets.length - 1
  if (num >= presets[lastIdx]!.numeric)
    return lastIdx

  for (let i = 0; i < lastIdx; i++) {
    const a = presets[i]!.numeric
    const b = presets[i + 1]!.numeric
    if (num >= a && num <= b) {
      // Interpolate logarithmically so photographic stops feel evenly spaced
      const t = Math.log(num / a) / Math.log(b / a)
      return i + Math.max(0, Math.min(1, t))
    }
  }
  return getDefaultExposureIndex(kind)
}

/** Check whether a stored value matches a preset (tolerant of "35 mm" vs "35mm", "2.0" vs "2", "1/4000s" vs "1/4000"). */
export function isExposurePresetActive(kind: ExposureFieldKind, currentRaw: string, preset: ExposurePreset): boolean {
  const normalized = normalizeExposureValue(kind, currentRaw)
  if (!normalized)
    return false
  if (normalized.toLowerCase() === preset.value.toLowerCase())
    return true
  const currentNum = parseExposureNumeric(kind, normalized)
  if (currentNum == null)
    return false
  return Math.abs(currentNum - preset.numeric) / Math.max(preset.numeric, 1e-6) < 0.005
}

/** Step one photographic stop forward (+1) or backward (-1) along the standard preset scale. */
export function stepExposurePreset(kind: ExposureFieldKind, currentRaw: string, delta: 1 | -1): string {
  const presets = getExposurePresets(kind)
  const currentNum = parseExposureNumeric(kind, currentRaw)
  if (currentNum == null)
    return presets[getDefaultExposureIndex(kind)]!.value

  const exactIdx = presets.findIndex(p => Math.abs(p.numeric - currentNum) / Math.max(p.numeric, 1e-6) < 0.005)
  if (exactIdx >= 0) {
    const nextIdx = Math.max(0, Math.min(presets.length - 1, exactIdx + delta))
    return presets[nextIdx]!.value
  }

  if (delta > 0) {
    const higher = presets.find(p => p.numeric > currentNum)
    return (higher ?? presets[presets.length - 1]!).value
  }
  for (let i = presets.length - 1; i >= 0; i--) {
    if (presets[i]!.numeric < currentNum)
      return presets[i]!.value
  }
  return presets[0]!.value
}
