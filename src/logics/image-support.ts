import type { AdaptiveImageFormat } from '#shared/atproto'

export interface BrowserImageSupport {
  jxl: boolean
  avif: boolean
  webp: boolean
}

export const JXL_PROBE_DATA_URI = 'data:image/jxl;base64,AAAADEpYTCANCocKAAAAFGZ0eXBqeGwgAAAAAGp4bCAAAAAfanhsY/8KABAQCQgCAQAsAMsvFSoIOQAAABMA'
export const AVIF_PROBE_DATA_URI = 'data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAHgAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAQAAAAEAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAIAAgACgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAJm1kYXQSAAoFGAAGhCAyExlHh4Yhh5555oJAAJBAyRxhQr4='
export const WEBP_PROBE_DATA_URI = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAsBMJaQAA3AA/vgfgAA='

let cachedSupportPromise: Promise<BrowserImageSupport> | null = null

export function probeImageDataUri(dataUri: string): Promise<boolean> {
  if (typeof Image === 'undefined')
    return Promise.resolve(false)

  return new Promise((resolve) => {
    const img = new Image()
    let settled = false
    const finish = (supported: boolean) => {
      if (settled)
        return
      settled = true
      img.onload = null
      img.onerror = null
      resolve(supported)
    }
    img.onload = () => {
      const ok = (img.naturalWidth === 1 && img.naturalHeight === 1) || (img.width === 1 && img.height === 1)
      finish(ok)
    }
    img.onerror = () => finish(false)
    img.src = dataUri
  })
}

export function detectBrowserImageSupport(): Promise<BrowserImageSupport> {
  if (typeof window === 'undefined')
    return Promise.resolve({ jxl: false, avif: false, webp: false })

  cachedSupportPromise ??= Promise.all([
    probeImageDataUri(JXL_PROBE_DATA_URI),
    probeImageDataUri(AVIF_PROBE_DATA_URI),
    probeImageDataUri(WEBP_PROBE_DATA_URI),
  ]).then(([jxl, avif, webp]) => ({ jxl, avif, webp }))

  return cachedSupportPromise
}

export function resolvePreferredImageFormat(
  support: Partial<{ jxl: boolean | null, avif: boolean | null, webp: boolean | null }>,
): AdaptiveImageFormat | undefined {
  if (support.jxl === true)
    return 'jxl'
  if (support.jxl === false && support.avif === true)
    return 'avif'
  if (support.jxl === false && support.avif === false && support.webp === true)
    return 'webp'
  if (support.jxl === false && support.avif === false && support.webp === false)
    return 'jpeg'
  return undefined
}

export function useImageFormatSupport() {
  const supportsJxl = useState<boolean | null>('browser-supports-jxl', () => null)
  const supportsAvif = useState<boolean | null>('browser-supports-avif', () => null)
  const supportsWebp = useState<boolean | null>('browser-supports-webp', () => null)

  function syncSupport(): Promise<void> | undefined {
    if (!import.meta.client)
      return undefined
    if (supportsJxl.value !== null && supportsAvif.value !== null && supportsWebp.value !== null)
      return undefined

    return detectBrowserImageSupport().then((support) => {
      supportsJxl.value = support.jxl
      supportsAvif.value = support.avif
      supportsWebp.value = support.webp
    })
  }

  if (import.meta.client && getCurrentInstance()) {
    onMounted(() => {
      void syncSupport()
    })
  }

  const preferredFormat = computed<AdaptiveImageFormat | undefined>(() =>
    resolvePreferredImageFormat({
      jxl: supportsJxl.value,
      avif: supportsAvif.value,
      webp: supportsWebp.value,
    }),
  )

  return {
    supportsJxl,
    supportsAvif,
    supportsWebp,
    preferredFormat,
    syncSupport,
  }
}
