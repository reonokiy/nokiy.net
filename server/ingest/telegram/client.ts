import type { TelegramFileInfo } from './types'

export const MAX_TELEGRAM_FILE_BYTES = 20 * 1024 * 1024

export interface TelegramBotClient {
  getFile: (fileId: string) => Promise<TelegramFileInfo>
  downloadFile: (filePath: string) => Promise<{ bytes: Uint8Array, contentType: string }>
}

export function guessMimeTypeFromPath(filePath: string, fallback = 'application/octet-stream'): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg'))
    return 'image/jpeg'
  if (lower.endsWith('.png'))
    return 'image/png'
  if (lower.endsWith('.webp'))
    return 'image/webp'
  if (lower.endsWith('.gif'))
    return 'image/gif'
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v'))
    return 'video/mp4'
  if (lower.endsWith('.webm'))
    return 'video/webm'
  if (lower.endsWith('.ogg') || lower.endsWith('.oga'))
    return 'audio/ogg'
  if (lower.endsWith('.mp3'))
    return 'audio/mpeg'
  if (lower.endsWith('.m4a'))
    return 'audio/mp4'
  if (lower.endsWith('.pdf'))
    return 'application/pdf'
  return fallback
}

export function createTelegramBotClient(options: {
  botToken: string
  apiBaseUrl?: string
  http?: typeof fetch
}): TelegramBotClient {
  const http = options.http ?? fetch
  const baseUrl = (options.apiBaseUrl || 'https://api.telegram.org').replace(/\/+$/, '')

  return {
    async getFile(fileId: string) {
      const res = await http(`${baseUrl}/bot${options.botToken}/getFile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_id: fileId }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok)
        throw new Error(`Telegram getFile failed with HTTP ${res.status}`)

      const data = await res.json() as { ok?: boolean, result?: TelegramFileInfo, description?: string }
      if (!data.ok || !data.result?.file_path)
        throw new Error(data.description || 'Telegram getFile did not return a file_path')

      if (data.result.file_size && data.result.file_size > MAX_TELEGRAM_FILE_BYTES)
        throw new Error(`Telegram file exceeds ${MAX_TELEGRAM_FILE_BYTES} byte limit`)

      return data.result
    },

    async downloadFile(filePath: string) {
      const cleanPath = filePath.replace(/^\/+/, '')
      const res = await http(`${baseUrl}/file/bot${options.botToken}/${cleanPath}`, {
        signal: AbortSignal.timeout(45_000),
      })
      if (!res.ok)
        throw new Error(`Telegram downloadFile failed with HTTP ${res.status}`)

      const contentLength = Number(res.headers.get('content-length') || 0)
      if (contentLength > MAX_TELEGRAM_FILE_BYTES)
        throw new Error(`Telegram file exceeds ${MAX_TELEGRAM_FILE_BYTES} byte limit`)

      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.byteLength > MAX_TELEGRAM_FILE_BYTES)
        throw new Error(`Telegram file exceeds ${MAX_TELEGRAM_FILE_BYTES} byte limit`)

      const rawType = res.headers.get('content-type')?.split(';')[0]?.trim()
      const contentType = rawType && rawType !== 'application/octet-stream'
        ? rawType
        : guessMimeTypeFromPath(cleanPath)

      return { bytes, contentType }
    },
  }
}
