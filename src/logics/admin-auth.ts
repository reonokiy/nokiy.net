import type { NuxtApp } from '#app'
import type { AdminSessionResponse, AdminUser } from '#shared/atproto'
import { defineStore } from 'pinia'
import { clearPersistedSnapshots, getHydrationCachedData, getPayloadCachedData, notifySwCacheInvalidation } from './cache'

export const PHOTO_LANGUAGE_OPTIONS = [
  { value: '', label: 'Unspecified' },
  { value: 'en', label: 'English' },
  { value: 'zh', label: 'Chinese' },
  { value: 'ja', label: 'Japanese' },
] as const

export const useAdminAuth = defineStore('admin-auth', () => {
  const nuxtApp = useNuxtApp()
  const enabled = ref(false)
  const authenticated = ref(false)
  const initialized = ref(false)
  const user = ref<AdminUser | null>(null)
  const loading = ref(false)

  let hasFetched = false
  let inFlight: Promise<AdminSessionResponse | null> | null = null

  function applySession(res?: AdminSessionResponse | null): void {
    if (!res) {
      enabled.value = false
      authenticated.value = false
      user.value = null
      initialized.value = true
      return
    }
    enabled.value = Boolean(res.enabled)
    authenticated.value = Boolean(res.authenticated && res.user)
    user.value = authenticated.value ? res.user : null
    initialized.value = true
    hasFetched = true
  }

  async function fetchSession(force = false): Promise<AdminSessionResponse | null> {
    if (import.meta.server)
      return null

    if (hasFetched && !force) {
      return {
        enabled: enabled.value,
        authenticated: authenticated.value,
        user: user.value,
      }
    }

    if (inFlight && !force)
      return inFlight

    const run = async (): Promise<AdminSessionResponse | null> => {
      loading.value = true
      try {
        const res = await $fetch<AdminSessionResponse>('/api/auth/admin/session', {
          credentials: 'include',
        })
        applySession(res)
        return {
          enabled: enabled.value,
          authenticated: authenticated.value,
          user: user.value,
        }
      }
      catch {
        applySession(null)
        return null
      }
      finally {
        loading.value = false
      }
    }

    const previous = inFlight
    const nextPromise = (force && previous
      ? previous.catch(() => null).then(() => run())
      : run()
    ).finally(() => {
      if (inFlight === nextPromise)
        inFlight = null
    })

    inFlight = nextPromise
    return nextPromise
  }

  function getLoginUrl(returnTo = '/'): string {
    const safeTarget = returnTo.startsWith('/') && !returnTo.startsWith('//')
      ? returnTo
      : '/'
    return `/api/auth/oidc/login?returnTo=${encodeURIComponent(safeTarget)}`
  }

  async function logout(): Promise<void> {
    if (import.meta.server)
      return
    try {
      await $fetch('/api/auth/admin/logout', {
        method: 'POST',
        credentials: 'include',
      })
    }
    catch {
      // Clear local admin session state even if network sign-out fails
    }
    finally {
      authenticated.value = false
      user.value = null
      hasFetched = true
      clearAdminSessionCaches(nuxtApp)
    }
  }

  return {
    enabled,
    authenticated,
    initialized,
    user,
    loading,
    applySession,
    fetchSession,
    getLoginUrl,
    logout,
  }
})

function clearAdminSessionCaches(nuxtApp: NuxtApp): void {
  const stores = [nuxtApp.payload?.data, nuxtApp.static?.data]
  for (const store of stores) {
    if (!store)
      continue
    delete store['admin-session']
    delete store['admin-photos']
    for (const key of Object.keys(store)) {
      if (key.startsWith('admin-photo:'))
        delete store[key]
    }
  }
}

export async function ensureAdminSession() {
  const adminAuth = useAdminAuth()
  const requestFetch = useRequestFetch()
  const { data } = await useAsyncData<AdminSessionResponse | null>(
    'admin-session',
    async () => {
      try {
        return await requestFetch<AdminSessionResponse>('/api/auth/admin/session', {
          credentials: 'include',
        })
      }
      catch {
        return { enabled: false, authenticated: false, user: null }
      }
    },
    {
      lazy: true,
      getCachedData: (key, nuxtApp, context) => {
        if (context.cause !== 'refresh:manual' && adminAuth.initialized && adminAuth.authenticated) {
          return {
            enabled: adminAuth.enabled,
            authenticated: adminAuth.authenticated,
            user: adminAuth.user,
          }
        }
        return getHydrationCachedData(key, nuxtApp, context)
      },
    },
  )

  if (data.value)
    adminAuth.applySession(data.value)

  watch(data, (next) => {
    if (next)
      adminAuth.applySession(next)
  })

  return { adminAuth }
}

export function invalidatePhotoCaches(nuxtApp: NuxtApp, rkey?: string, slugs?: Array<string | undefined>): void {
  const invalidatedKeys = new Set<string>(['photos-gallery', 'admin-photos', 'timeline:all'])
  const stores = [nuxtApp.payload?.data, nuxtApp.static?.data]
  for (const store of stores) {
    if (!store)
      continue
    delete store['photos-gallery']
    delete store['admin-photos']
    for (const key of Object.keys(store)) {
      if (key.startsWith('timeline:')) {
        delete store[key]
        invalidatedKeys.add(key)
      }
    }
    if (rkey) {
      delete store[`photo:${rkey}`]
      delete store[`admin-photo:${rkey}`]
      invalidatedKeys.add(`photo:${rkey}`)
      invalidatedKeys.add(`admin-photo:${rkey}`)
    }
    delete store['admin-photo-tag-facets']
    if (slugs) {
      for (const slug of slugs) {
        if (slug) {
          delete store[`photo:${slug}`]
          delete store[`admin-photo:${slug}`]
          invalidatedKeys.add(`photo:${slug}`)
          invalidatedKeys.add(`admin-photo:${slug}`)
        }
      }
    }
  }
  clearPersistedSnapshots([...invalidatedKeys])
  notifySwCacheInvalidation(['/api/photos', '/api/timeline'])
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function pickNonEmptyString(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim())
      return candidate.trim()
  }
  return undefined
}

export function getApiErrorStatus(err: unknown): number | undefined {
  const record = asRecord(err)
  if (!record)
    return undefined
  if (typeof record.statusCode === 'number')
    return record.statusCode
  if (typeof record.status === 'number')
    return record.status
  const response = asRecord(record.response)
  if (response && typeof response.status === 'number')
    return response.status
  const data = asRecord(record.data)
  if (data && typeof data.statusCode === 'number')
    return data.statusCode
  return undefined
}

export function isUnauthorizedError(err: unknown): boolean {
  return getApiErrorStatus(err) === 401
}

export function extractApiErrorMessage(err: unknown, fallback: string): string {
  if (isUnauthorizedError(err))
    return 'Your admin session has expired. Please sign in again.'
  const record = asRecord(err)
  const data = asRecord(record?.data)
  const extracted = pickNonEmptyString(
    data?.statusMessage,
    data?.message,
    data?.error,
    record?.statusMessage,
    record?.message,
  )
  return extracted || fallback
}

export function formatDatetimeLocalValue(iso?: string): string {
  if (!iso)
    return ''
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime()))
    return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}:${pad(parsed.getSeconds())}`
}

export function parseDatetimeLocalToIso(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed)
    return ''
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime()))
    return null
  return parsed.toISOString()
}

export interface PhotoTagSuggestion {
  name: string
  count: number
}

export function usePhotoTagSuggestions() {
  const nuxtApp = useNuxtApp()
  const adminAuth = useAdminAuth()
  const { data } = useFetch<{ facets?: { tags?: PhotoTagSuggestion[] } }>('/api/admin/photos', {
    key: 'admin-photo-tag-facets',
    query: { limit: 1 },
    credentials: 'include',
    server: false,
    lazy: true,
    immediate: adminAuth.authenticated,
    watch: [() => adminAuth.authenticated],
    getCachedData: getPayloadCachedData,
  })

  return computed<PhotoTagSuggestion[]>(() => {
    const fromFacets = data.value?.facets?.tags
    if (fromFacets?.length)
      return fromFacets
    for (const key of ['admin-photos', 'photos-gallery'] as const) {
      const cached = nuxtApp.payload.data[key] as { facets?: { tags?: PhotoTagSuggestion[] } } | undefined
      if (cached?.facets?.tags?.length)
        return cached.facets.tags
    }
    return []
  })
}

export function parseTagsInput(raw: string): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const part of raw.split(',')) {
    const cleaned = part.trim()
    if (!cleaned || seen.has(cleaned))
      continue
    seen.add(cleaned)
    tags.push(cleaned)
  }
  return tags
}
