<script setup lang="ts">
import type { PhotoItem } from '#shared/atproto'
import IconDelete from '~icons/ri/delete-bin-line'
import IconEdit from '~icons/ri/edit-line'
import IconExternalLink from '~icons/ri/external-link-line'
import IconHashtag from '~icons/ri/hashtag'
import IconImageAdd from '~icons/ri/image-add-line'
import IconLoader from '~icons/ri/loader-4-line'
import IconSearch from '~icons/ri/search-line'
import { getPhotoPath } from '#shared/atproto'
import { formatPhotoDate, getPhotoThumbnailUrl } from '~/components/photos/helpers'
import {
  ensureAdminSession,
  extractApiErrorMessage,
  invalidatePhotoCaches,
  isUnauthorizedError,
} from '~/logics/admin-auth'
import { getPayloadCachedData } from '~/logics/cache'
import { useViewTransitionTarget } from '~/logics/view-transition'

useHead({
  title: 'Photos - Admin - Nokiy',
})

const nuxtApp = useNuxtApp()
const requestFetch = useRequestFetch()
const { adminAuth } = await ensureAdminSession()
const { activeTransitionKey, heroStyle } = useViewTransitionTarget()

const searchQuery = ref('')
const selectedTag = ref<string>()
const confirmDeleteRkey = ref<string>()
const deletingRkey = ref<string>()
const actionError = ref('')

const { data, status, error, refresh } = await useAsyncData<{
  items: PhotoItem[]
  total: number
} | null>(
  'admin-photos',
  async () => {
    if (!adminAuth.authenticated)
      return null
    return await requestFetch<{ items: PhotoItem[], total: number }>('/api/admin/photos', {
      query: { limit: 500 },
      credentials: 'include',
    })
  },
  {
    lazy: true,
    watch: [() => adminAuth.authenticated],
    getCachedData: (key, nuxtApp, context) => {
      if (!adminAuth.authenticated)
        return undefined
      return getPayloadCachedData<{ items: PhotoItem[], total: number } | null>(key, nuxtApp, context) ?? undefined
    },
  },
)

const photos = computed(() => data.value?.items ?? [])
const loading = computed(() => adminAuth.authenticated && !data.value && !error.value && (status.value === 'pending' || status.value === 'idle'))
const loadError = computed(() =>
  adminAuth.authenticated && error.value
    ? extractApiErrorMessage(error.value, 'Failed to load photos')
    : '',
)

const allTags = computed(() => {
  const counts = new Map<string, number>()
  for (const photo of photos.value) {
    for (const tag of photo.tags)
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }))
})

const filteredPhotos = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return photos.value.filter((photo) => {
    if (selectedTag.value && !photo.tags.includes(selectedTag.value))
      return false
    if (!q)
      return true
    const haystack = [
      photo.rkey,
      photo.slug,
      photo.caption,
      photo.location,
      photo.camera,
      photo.lens,
      ...photo.tags,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return haystack.includes(q)
  })
})

function toggleTag(tag: string) {
  selectedTag.value = selectedTag.value === tag ? undefined : tag
}

function clearFilters() {
  searchQuery.value = ''
  selectedTag.value = undefined
}

async function handleDelete(rkey: string) {
  if (deletingRkey.value)
    return
  deletingRkey.value = rkey
  actionError.value = ''
  try {
    await $fetch(`/api/photos/${encodeURIComponent(rkey)}`, {
      method: 'DELETE',
      credentials: 'include',
    })
    confirmDeleteRkey.value = undefined
    invalidatePhotoCaches(nuxtApp, rkey)
    await Promise.all([
      refresh(),
      refreshNuxtData(['photos-gallery', 'timeline:all', 'timeline:photo']),
    ])
  }
  catch (err) {
    actionError.value = extractApiErrorMessage(err, `Failed to delete ${rkey}`)
    if (isUnauthorizedError(err))
      void adminAuth.fetchSession(true)
  }
  finally {
    deletingRkey.value = undefined
  }
}

watch(error, (err) => {
  if (err && isUnauthorizedError(err))
    void adminAuth.fetchSession(true)
})
</script>

<template>
  <AdminShell active-tab="photos">
    <div class="space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="relative flex-1 min-w-52 max-w-sm">
          <IconSearch
            class="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            v-model="searchQuery"
            type="search"
            aria-label="Filter photos"
            placeholder="Filter by caption, location, camera, tag..."
            class="h-9 w-full rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-900/40 pl-8.5 pr-3 text-xs font-sans text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:border-zinc-500 dark:focus:border-zinc-400 focus:ring-2 focus:ring-zinc-500/15 outline-none transition-colors"
          >
        </div>

        <div class="flex items-center gap-3">
          <span class="text-xs font-sans tabular-nums text-zinc-500 dark:text-zinc-400">
            {{ filteredPhotos.length }} {{ filteredPhotos.length === 1 ? 'photo' : 'photos' }}
          </span>
          <NuxtLink
            to="/admin/photos/upload"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-800 dark:border-zinc-200 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium font-sans no-underline hover:opacity-90 transition-opacity"
          >
            <IconImageAdd class="w-3.5 h-3.5" aria-hidden="true" />
            <span>Upload photos</span>
          </NuxtLink>
        </div>
      </div>

      <div v-if="allTags.length" class="flex flex-wrap items-center gap-2 text-xs">
        <button
          v-for="tag in allTags"
          :key="tag.name"
          type="button"
          :aria-pressed="selectedTag === tag.name"
          class="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md border-0 transition cursor-pointer font-sans"
          :class="selectedTag === tag.name
            ? 'bg-zinc:15 text-[var(--fg-deeper)] op100 font-medium'
            : 'bg-transparent text-[var(--fg)] op50 hover:op95 hover:bg-zinc:10'"
          @click="toggleTag(tag.name)"
        >
          <IconHashtag class="inline-block w-[1.05em] h-[1.05em] shrink-0" aria-hidden="true" />
          <span>{{ tag.name }}</span>
          <span class="opacity-55 ml-0.5 tabular-nums">{{ tag.count }}</span>
        </button>

        <button
          v-if="selectedTag || searchQuery.trim()"
          type="button"
          class="px-2 py-0.5 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 bg-transparent border-0 cursor-pointer transition-colors font-sans"
          @click="clearFilters"
        >
          Clear
        </button>
      </div>

      <p
        v-if="actionError || loadError"
        role="alert"
        class="text-xs font-sans text-red-600 dark:text-red-400 m-0"
      >
        {{ actionError || loadError }}
      </p>

      <Transition name="fade" mode="out-in">
        <PageLoading v-if="loading" key="loading" variant="admin-list" label="Loading photos" />

        <div v-else-if="filteredPhotos.length" key="list" class="divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
          <div
            v-for="(photo, idx) in filteredPhotos"
            :key="photo.rkey"
            data-admin-photo-row
            class="py-3.5 flex items-center gap-4"
          >
            <NuxtLink
              :to="`/admin/photos/${photo.rkey}`"
              class="shrink-0 block w-20 h-14 rounded-md overflow-hidden bg-zinc-100 dark:bg-zinc-900 no-underline"
              :style="heroStyle(`admin-photo:${photo.rkey}`, 'vt-photo')"
            >
              <img
                :src="getPhotoThumbnailUrl(photo)"
                :alt="photo.caption || photo.rkey"
                :loading="idx < 8 || activeTransitionKey === `admin-photo:${photo.rkey}` ? 'eager' : 'lazy'"
                :decoding="idx < 8 || activeTransitionKey === `admin-photo:${photo.rkey}` ? 'sync' : 'async'"
                class="no-preview block w-full h-full object-cover m-0!"
              >
            </NuxtLink>

            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <NuxtLink
                  :to="`/admin/photos/${photo.rkey}`"
                  class="text-sm font-medium font-sans text-zinc-900 dark:text-zinc-100 hover:opacity-80 no-underline truncate"
                >
                  {{ photo.caption || photo.slug || photo.rkey }}
                </NuxtLink>

                <div class="flex items-center gap-3 text-xs font-sans shrink-0">
                  <NuxtLink
                    :to="`/admin/photos/${photo.rkey}`"
                    class="inline-flex items-center gap-1 text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 no-underline"
                  >
                    <IconEdit class="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Edit</span>
                  </NuxtLink>

                  <NuxtLink
                    :to="getPhotoPath(photo)"
                    class="inline-flex items-center gap-1 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 no-underline"
                  >
                    <IconExternalLink class="w-3.5 h-3.5" aria-hidden="true" />
                    <span>View</span>
                  </NuxtLink>

                  <button
                    v-if="confirmDeleteRkey !== photo.rkey"
                    type="button"
                    :disabled="Boolean(deletingRkey)"
                    class="inline-flex items-center gap-1 bg-transparent border-0 p-0 font-sans text-xs text-zinc-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400 cursor-pointer transition-colors disabled:opacity-40"
                    @click="confirmDeleteRkey = photo.rkey; actionError = ''"
                  >
                    <IconDelete class="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Delete</span>
                  </button>
                  <span v-else class="inline-flex items-center gap-2">
                    <button
                      type="button"
                      :disabled="deletingRkey === photo.rkey"
                      class="inline-flex items-center gap-1 bg-transparent border-0 p-0 font-sans text-xs text-red-600 dark:text-red-400 hover:underline underline-offset-4 cursor-pointer disabled:op40"
                      @click="handleDelete(photo.rkey)"
                    >
                      <IconLoader
                        v-if="deletingRkey === photo.rkey"
                        class="w-3 h-3 animate-spin"
                        aria-hidden="true"
                      />
                      <span>{{ deletingRkey === photo.rkey ? 'Deleting...' : 'Confirm delete' }}</span>
                    </button>
                    <button
                      type="button"
                      :disabled="deletingRkey === photo.rkey"
                      class="bg-transparent border-0 p-0 font-sans text-xs text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 cursor-pointer disabled:op40"
                      @click="confirmDeleteRkey = undefined"
                    >
                      Cancel
                    </button>
                  </span>
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs font-sans text-zinc-500 dark:text-zinc-400">
                <span v-if="photo.slug" class="text-zinc-500 dark:text-zinc-400">/photos/{{ photo.slug }}</span>
                <time v-if="formatPhotoDate(photo)" :datetime="photo.takenAt || photo.createdAt" class="tabular-nums">{{ formatPhotoDate(photo) }}</time>
                <span v-if="photo.camera">{{ photo.camera }}</span>
                <span v-if="photo.location">{{ photo.location }}</span>
              </div>

              <div v-if="photo.tags.length" class="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs pt-0.5">
                <button
                  v-for="tag in photo.tags"
                  :key="tag"
                  type="button"
                  class="inline-flex items-center gap-0.5 bg-transparent border-0 p-0 font-sans text-[var(--fg)] op50 hover:op95 cursor-pointer transition-opacity"
                  @click="toggleTag(tag)"
                >
                  <IconHashtag class="inline-block w-[0.95em] h-[0.95em] shrink-0" aria-hidden="true" />
                  <span>{{ tag }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div v-else-if="selectedTag || searchQuery.trim()" key="no-match" class="py-8 text-sm text-zinc-500 dark:text-zinc-400 flex items-center gap-3">
          <span>No photos match the current filter.</span>
          <button
            type="button"
            class="text-xs underline bg-transparent border-0 p-0 text-inherit cursor-pointer"
            @click="clearFilters"
          >
            Clear
          </button>
        </div>

        <div v-else key="empty" class="py-8 text-sm op50">
          { no photos yet }
        </div>
      </Transition>

      <div class="pt-4">
        <BackLink to="/photos" label="View public gallery" />
      </div>
    </div>
  </AdminShell>
</template>
