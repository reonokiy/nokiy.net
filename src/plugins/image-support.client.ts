import { detectBrowserImageSupport, useImageFormatSupport } from '~/logics/image-support'

export default defineNuxtPlugin(() => {
  // Start image decode probes immediately while SSR hydration finishes, then
  // commit state once hydrated so SSR DOM matches on first pass.
  const probePromise = detectBrowserImageSupport()
  const { supportsJxl, supportsAvif, supportsWebp } = useImageFormatSupport()

  onNuxtReady(() => {
    void probePromise.then((support) => {
      supportsJxl.value = support.jxl
      supportsAvif.value = support.avif
      supportsWebp.value = support.webp
    })
  })
})
