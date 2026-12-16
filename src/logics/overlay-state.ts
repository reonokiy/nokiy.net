type OverlayListener = (open: boolean) => void

let darkOverlayCount = 0
const listeners = new Set<OverlayListener>()

function notifyListeners() {
  const isOpen = darkOverlayCount > 0
  for (const listener of listeners) {
    try {
      listener(isOpen)
    }
    catch {}
  }
}

export function hasActiveDarkOverlay(): boolean {
  return darkOverlayCount > 0
}

export function onDarkOverlayChange(listener: OverlayListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Claim a fullscreen dark overlay (e.g. photo/image lightbox) so dynamic
 * `theme-color` and background animations react without observing `document.body`.
 * Returns an idempotent release function.
 */
export function acquireDarkOverlay(): () => void {
  let released = false
  darkOverlayCount += 1
  if (darkOverlayCount === 1)
    notifyListeners()

  return () => {
    if (released)
      return
    released = true
    darkOverlayCount = Math.max(0, darkOverlayCount - 1)
    if (darkOverlayCount === 0)
      notifyListeners()
  }
}
