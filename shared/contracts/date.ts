export const DEFAULT_SITE_TIMEZONE = 'Asia/Shanghai'

export const ISO_DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function isValidDateKey(value: string): boolean {
  if (!ISO_DATE_KEY_PATTERN.test(value))
    return false
  const [yRaw, mRaw, dRaw] = value.split('-')
  const year = Number.parseInt(yRaw!, 10)
  const month = Number.parseInt(mRaw!, 10)
  const day = Number.parseInt(dRaw!, 10)
  if (month < 1 || month > 12 || day < 1 || day > 31)
    return false
  const candidate = new Date(Date.UTC(year, month - 1, day))
  return (
    candidate.getUTCFullYear() === year
    && candidate.getUTCMonth() === month - 1
    && candidate.getUTCDate() === day
  )
}

export function normalizeTimeZone(raw?: string): string {
  const trimmed = raw?.trim()
  if (!trimmed)
    return DEFAULT_SITE_TIMEZONE
  try {
    // Validate IANA timezone name via Intl before using it in SQL or formatting.
    void new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
    return trimmed
  }
  catch {
    return DEFAULT_SITE_TIMEZONE
  }
}

export function toSiteDateKey(iso: string | Date, timeZone = DEFAULT_SITE_TIMEZONE): string {
  const date = iso instanceof Date ? iso : new Date(iso)
  if (Number.isNaN(date.getTime()))
    return ''
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: normalizeTimeZone(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)

  const year = parts.find(p => p.type === 'year')?.value
  const month = parts.find(p => p.type === 'month')?.value
  const day = parts.find(p => p.type === 'day')?.value
  if (!year || !month || !day)
    return ''
  return `${year}-${month}-${day}`
}
