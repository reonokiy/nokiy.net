const THEME_COLOR_DARK = '#050505'
const THEME_COLOR_LIGHT = '#ffffff'
const MODAL_DIALOG_SELECTOR = '[role="dialog"][aria-modal="true"]'

function resolveThemeColor(): string {
  const root = document.documentElement
  if (root.classList.contains('dark'))
    return THEME_COLOR_DARK
  if (root.classList.contains('vt-viewer') && root.dataset.vtViewer !== 'close')
    return THEME_COLOR_DARK
  if (document.body?.querySelector(MODAL_DIALOG_SELECTOR))
    return THEME_COLOR_DARK
  return THEME_COLOR_LIGHT
}

function getOrCreateDynamicThemeColorMeta(): HTMLMetaElement | null {
  const head = document.head
  if (!head)
    return null

  let meta = head.querySelector<HTMLMetaElement>('meta[name="theme-color"][data-dynamic-theme-color]')
  const firstThemeMeta = head.querySelector('meta[name="theme-color"]')

  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    meta.setAttribute('data-dynamic-theme-color', '')
    head.insertBefore(meta, firstThemeMeta && firstThemeMeta.parentNode === head ? firstThemeMeta : null)
  }
  else if (firstThemeMeta && firstThemeMeta !== meta && firstThemeMeta.parentNode === head) {
    head.insertBefore(meta, firstThemeMeta)
  }

  return meta
}

function postSwInvalidation(rawPrefixes: unknown[]) {
  if (!('serviceWorker' in navigator))
    return

  const prefixes = rawPrefixes.filter((prefix): prefix is string => typeof prefix === 'string' && prefix.length > 0)
  if (!prefixes.length)
    return

  const message = { type: 'INVALIDATE_PREFIXES', prefixes }
  const controller = navigator.serviceWorker.controller
  if (controller) {
    controller.postMessage(message)
    return
  }

  void navigator.serviceWorker.getRegistration('/')
    .then((registration) => {
      registration?.active?.postMessage(message)
    })
    .catch(() => {})
}

export default defineNuxtPlugin(() => {
  let lastAppliedColor: string | null = null
  let bodySyncQueued = false

  function syncThemeColor() {
    const meta = getOrCreateDynamicThemeColorMeta()
    if (!meta)
      return

    const nextColor = resolveThemeColor()
    if (lastAppliedColor !== nextColor || meta.content !== nextColor) {
      meta.content = nextColor
      lastAppliedColor = nextColor
    }
  }

  function scheduleBodyThemeSync() {
    if (bodySyncQueued || document.documentElement.classList.contains('dark'))
      return
    bodySyncQueued = true
    queueMicrotask(() => {
      bodySyncQueued = false
      syncThemeColor()
    })
  }

  syncThemeColor()

  if (typeof MutationObserver !== 'undefined') {
    const rootObserver = new MutationObserver(() => {
      syncThemeColor()
    })
    rootObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-vt-viewer'],
    })

    if (document.body) {
      const bodyObserver = new MutationObserver(() => {
        scheduleBodyThemeSync()
      })
      bodyObserver.observe(document.body, {
        childList: true,
        subtree: true,
      })
    }
  }

  window.addEventListener('nokiy:sw-invalidate', (event) => {
    const detail = (event as CustomEvent<{ prefixes?: unknown } | unknown[]>).detail
    const rawPrefixes = Array.isArray(detail) ? detail : detail?.prefixes
    if (!Array.isArray(rawPrefixes))
      return
    postSwInvalidation(rawPrefixes)
  })

  onNuxtReady(() => {
    syncThemeColor()

    if (!import.meta.dev && 'serviceWorker' in navigator) {
      void navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .catch(() => {})
    }
  })
})
