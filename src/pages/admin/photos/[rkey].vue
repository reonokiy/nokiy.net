<script setup lang="ts">
import type { PhotoItem } from '#shared/atproto'
import {
  ensureAdminSession,
  extractApiErrorMessage,
  getApiErrorStatus,
  isUnauthorizedError,
} from '~/logics/admin-auth'
import { findCachedPhoto } from '~/logics/cache'
import { skipNextViewTransitionHeroOnce } from '~/logics/view-transition'

const route = useRoute()
const router = useRouter()
const requestFetch = useRequestFetch()
const { adminAuth } = await ensureAdminSession()

const rkey = computed(() => String(route.params.rkey || ''))

const { data: photo, status, error, refresh } = await useAsyncData<PhotoItem | null>(
  () => `admin-photo:${rkey.value}`,
  async () => {
    if (!adminAuth.authenticated || !rkey.value)
      return null
    return await requestFetch<PhotoItem>(`/api/admin/photos/${encodeURIComponent(rkey.value)}`, {
      credentials: 'include',
    })
  },
  {
    lazy: true,
    watch: [rkey, () => adminAuth.authenticated],
    getCachedData: (key, nuxtApp, ctx) => findCachedPhoto(rkey.value, key, nuxtApp, ctx),
  },
)

const loading = computed(() => adminAuth.authenticated && !photo.value && !error.value && (status.value === 'pending' || status.value === 'idle'))
const errorStatus = computed(() => error.value ? getApiErrorStatus(error.value) : undefined)
const isNotFound = computed(() =>
  adminAuth.authenticated
  && !loading.value
  && (errorStatus.value === 404 || (!error.value && !photo.value)),
)

if (import.meta.server && isNotFound.value)
  setResponseStatus(404)

useHead(() => ({
  title: photo.value?.caption
    ? `Edit: ${photo.value.caption} - Admin - Nokiy`
    : (isNotFound.value ? '404 - Photo not found' : `Edit ${rkey.value || 'photo'} - Admin - Nokiy`),
}))

async function handleSaved() {
  await refresh()
}

async function handleDeleted() {
  skipNextViewTransitionHeroOnce()
  await router.push('/admin/photos')
}

watch(error, (err) => {
  if (err && isUnauthorizedError(err))
    void adminAuth.fetchSession(true)
})
</script>

<template>
  <AdminShell active-tab="photos">
    <PageLoading v-if="loading" variant="admin-form" label="Loading photo" />

    <div v-else-if="isNotFound" class="py-8 space-y-3">
      <h1 class="m-0!">
        404
      </h1>
      <p class="m-0! op60">
        Photo not found.
      </p>
      <div>
        <BackLink to="/admin/photos" label="Back to photos" />
      </div>
    </div>

    <div v-else-if="error" role="alert" class="py-8 space-y-3 font-sans">
      <p class="text-sm text-red-600 dark:text-red-400 m-0">
        {{ extractApiErrorMessage(error, 'Failed to load photo') }}
      </p>
      <div class="flex items-center gap-4">
        <button
          type="button"
          class="px-3 py-1.5 text-xs font-medium rounded-sm border border-zinc-300 dark:border-zinc-700 bg-transparent cursor-pointer text-inherit hover:border-zinc-500 transition"
          @click="refresh()"
        >
          Retry
        </button>
        <BackLink to="/admin/photos" label="Back to photos" />
      </div>
    </div>

    <template v-else-if="photo">
      <PhotoMetadataForm
        :photo="photo"
        @saved="handleSaved"
        @deleted="handleDeleted"
      />

      <div class="mt-8">
        <BackLink to="/admin/photos" label="Back to photos" />
      </div>
    </template>
  </AdminShell>
</template>
