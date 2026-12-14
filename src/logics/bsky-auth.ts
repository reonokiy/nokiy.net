import type { BskyViewerSession } from '#shared/atproto'

interface SessionResponse {
  authenticated?: boolean
  viewer?: BskyViewerSession | null
}

const DRAFT_KEY_PREFIX = 'nokiy-comment-draft:'

function isValidHandleOrDid(value: string): boolean {
  if (/^did:[a-z0-9]+:[\w.:%-]{1,256}$/.test(value))
    return true
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value)
}

export function saveCommentDraft(targetKey: string, text: string): void {
  if (import.meta.env.SSR)
    return
  try {
    const trimmed = text.trim()
    const key = `${DRAFT_KEY_PREFIX}${targetKey}`
    if (trimmed)
      sessionStorage.setItem(key, text)
    else
      sessionStorage.removeItem(key)
  }
  catch {
    // Ignore storage access errors in restricted browsing contexts
  }
}

export function consumeCommentDraft(targetKey: string): string {
  if (import.meta.env.SSR)
    return ''
  try {
    const key = `${DRAFT_KEY_PREFIX}${targetKey}`
    const value = sessionStorage.getItem(key) ?? ''
    if (value)
      sessionStorage.removeItem(key)
    return value
  }
  catch {
    return ''
  }
}

export async function fetchBskySession(): Promise<BskyViewerSession | null> {
  if (import.meta.env.SSR)
    return null
  try {
    const res = await fetch('/api/auth/bsky/session', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
    if (!res.ok)
      return null
    const data = await res.json() as SessionResponse
    return data.authenticated && data.viewer ? data.viewer : null
  }
  catch {
    return null
  }
}

function submitLoopbackStartForm(actionUrl: string, handle: string, returnTo: string): void {
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = actionUrl
  form.style.display = 'none'

  const fields: Array<[string, string]> = [
    ['handle', handle],
    ['returnTo', returnTo],
  ]
  for (const [name, value] of fields) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = name
    input.value = value
    form.appendChild(input)
  }

  document.body.appendChild(form)
  form.submit()
}

export async function startBskySignIn(handle: string, returnTo: string): Promise<void> {
  const normalized = handle.trim().replace(/^@/, '').toLowerCase()
  if (normalized && !isValidHandleOrDid(normalized))
    throw new Error('Please enter a valid Bluesky handle (e.g. alice.bsky.social)')

  // RFC 8252 / ATProto loopback OAuth callbacks must target 127.0.0.1 rather than localhost.
  // Hand off seamlessly via a top-level POST so the transaction cookie is bound to 127.0.0.1.
  if (typeof window !== 'undefined' && window.location.hostname === 'localhost') {
    const portSuffix = window.location.port ? `:${window.location.port}` : ''
    submitLoopbackStartForm(`http://127.0.0.1${portSuffix}/oauth/start`, normalized, returnTo)
    return
  }

  const res = await fetch('/api/auth/bsky/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      handle: normalized,
      returnTo,
    }),
  })

  const data = await res.json().catch(() => ({})) as {
    authorizeUrl?: string
    message?: string
    statusMessage?: string
  }
  if (!res.ok || !data.authorizeUrl)
    throw new Error(data.message || data.statusMessage || `Failed to start Bluesky sign-in (${res.status})`)

  window.location.assign(data.authorizeUrl)
}

export async function signOutBsky(): Promise<void> {
  try {
    await fetch('/api/auth/bsky/logout', {
      method: 'POST',
      credentials: 'same-origin',
    })
  }
  catch {
    // Ignore network errors on sign-out
  }
}
