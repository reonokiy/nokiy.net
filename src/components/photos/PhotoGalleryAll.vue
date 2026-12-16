<script setup lang="ts">
import type { PhotoItem } from '#shared/atproto'
import IconCalendar from '~icons/ri/calendar-line'
import IconClose from '~icons/ri/close-line'
import IconHashtag from '~icons/ri/hashtag'
import { DEFAULT_SITE_TIMEZONE, isValidDateKey, toSiteDateKey } from '#shared/atproto'
import { formatDate } from '~/logics'
import { getPayloadCachedData, recordCacheFresh, revalidateIfStale } from '~/logics/cache'

const props = defineProps<{
  limit?: number
}>()

const route = useRoute()
const router = useRouter()

const PHOTOS_CACHE_KEY = 'photos-gallery'
const PHOTOS_STALE_MS = 60_000

const { data, status, error, refresh } = await useFetch<{
  items: PhotoItem[]
  total: number
  timeZone?: string
}>('/api/photos', {
  key: PHOTOS_CACHE_KEY,
  lazy: true,
  getCachedData: getPayloadCachedData,
  query: { limit: 200 },
})

watch(status, (next, prev) => {
  if (prev === 'pending' && next === 'success' && !error.value && data.value)
    recordCacheFresh(PHOTOS_CACHE_KEY, data.value)
}, { flush: 'sync' })

onMounted(() => {
  if (!data.value || status.value === 'pending')
    return
  void revalidateIfStale(PHOTOS_CACHE_KEY, async () => {
    await refresh()
    return !error.value
  }, PHOTOS_STALE_MS)
})

const photos = computed(() => data.value?.items ?? [])
const galleryTimeZone = computed(() => data.value?.timeZone || DEFAULT_SITE_TIMEZONE)

const selectedDate = computed(() => {
  const raw = typeof route.query.date === 'string' ? route.query.date.trim() : ''
  return isValidDateKey(raw) ? raw : undefined
})
const selectedTag = computed(() => typeof route.query.tag === 'string' && route.query.tag ? route.query.tag : undefined)

const needsServerDateLookup = computed(() =>
  Boolean(selectedDate.value && data.value && data.value.total > photos.value.length),
)
const serverDatePhotos = ref<PhotoItem[] | null>(null)
const loadingDatePhotos = ref(false)
let latestDateLookupId = 0

watch([selectedDate, needsServerDateLookup], async ([date, useServer]) => {
  const requestId = ++latestDateLookupId
  if (!date || !useServer) {
    serverDatePhotos.value = null
    loadingDatePhotos.value = false
    return
  }

  loadingDatePhotos.value = true
  try {
    const res = await $fetch<{ items: PhotoItem[] }>('/api/photos', {
      query: { date, limit: 200 },
    })
    if (requestId === latestDateLookupId)
      serverDatePhotos.value = res.items ?? []
  }
  finally {
    if (requestId === latestDateLookupId)
      loadingDatePhotos.value = false
  }
}, { immediate: true })

const loading = computed(() =>
  loadingDatePhotos.value
  || (!photos.value.length && !error.value && (status.value === 'pending' || status.value === 'idle')),
)
const photosError = computed(() => error.value ? (error.value.statusMessage || error.value.message || 'Failed to load') : null)
const hasActiveFilters = computed(() => Boolean(selectedDate.value || selectedTag.value))

const filteredPhotos = computed(() => {
  let list = needsServerDateLookup.value && serverDatePhotos.value
    ? serverDatePhotos.value
    : photos.value

  if (selectedDate.value && !(needsServerDateLookup.value && serverDatePhotos.value))
    list = list.filter(p => toSiteDateKey(p.createdAt, galleryTimeZone.value) === selectedDate.value)
  if (selectedTag.value)
    list = list.filter(p => p.tags.includes(selectedTag.value!))
  if (props.limit)
    return list.slice(0, props.limit)
  return list
})

const showToolbar = computed(() => !props.limit && hasActiveFilters.value)

function updateFilterQuery(patch: { date?: string, tag?: string }) {
  const nextQuery = { ...route.query }
  if ('date' in patch) {
    if (patch.date)
      nextQuery.date = patch.date
    else
      delete nextQuery.date
  }
  if ('tag' in patch) {
    if (patch.tag)
      nextQuery.tag = patch.tag
    else
      delete nextQuery.tag
  }
  void router.replace({ query: nextQuery })
}

function clearDateFilter() {
  updateFilterQuery({ date: undefined })
}

function clearTagFilter() {
  updateFilterQuery({ tag: undefined })
}

function clearFilters() {
  updateFilterQuery({ date: undefined, tag: undefined })
}
</script>

<template>
  <div class="max-w-prose mx-auto text-base">
    <Transition name="chip-pop">
      <div
        v-if="showToolbar"
        data-markdown-ignore
        role="toolbar"
        aria-label="Filter photos"
        class="mb-6 flex flex-wrap items-center gap-2 text-xs"
      >
        <button
          v-if="selectedDate"
          type="button"
          :aria-pressed="true"
          aria-label="Clear date filter"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded border-0 transition-[opacity,background-color,transform] duration-150 active:scale-96 cursor-pointer bg-zinc:15 text-[var(--fg-deeper)] op100 font-medium"
          @click="clearDateFilter"
        >
          <IconCalendar class="inline-block w-[1.05em] h-[1.05em] shrink-0" aria-hidden="true" />
          <span>{{ formatDate(selectedDate, false) }}</span>
          <IconClose class="inline-block w-[1.05em] h-[1.05em] shrink-0 opacity-65" aria-hidden="true" />
        </button>

        <button
          v-if="selectedTag"
          type="button"
          :aria-pressed="true"
          aria-label="Clear tag filter"
          class="inline-flex items-center gap-1 px-2 py-0.5 rounded border-0 transition-[opacity,background-color,transform] duration-150 active:scale-96 cursor-pointer bg-zinc:15 text-[var(--fg-deeper)] op100 font-medium"
          @click="clearTagFilter"
        >
          <IconHashtag class="inline-block w-[1.05em] h-[1.05em] shrink-0" aria-hidden="true" />
          <span>{{ selectedTag }}</span>
          <IconClose class="inline-block w-[1.05em] h-[1.05em] shrink-0 opacity-65" aria-hidden="true" />
        </button>

        <button
          v-if="selectedDate && selectedTag"
          type="button"
          class="px-2 py-1 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 bg-transparent border-0 cursor-pointer transition-colors"
          @click="clearFilters"
        >
          Clear filters
        </button>
      </div>
    </Transition>

    <PhotoGrid v-if="filteredPhotos.length" :photos="filteredPhotos" />

    <div
      v-else-if="photosError"
      role="alert"
      class="py-8 text-sm text-red-600 dark:text-red-400 flex items-center gap-3"
    >
      <span>Failed to load photos: {{ photosError }}</span>
      <button
        type="button"
        class="text-xs underline bg-transparent border-0 p-0 text-inherit cursor-pointer"
        @click="refresh()"
      >
        Retry
      </button>
    </div>

    <PageLoading v-else-if="loading" variant="gallery" label="Loading photos" />

    <div v-else-if="hasActiveFilters" class="py-8 text-sm text-zinc-500 dark:text-zinc-400 flex items-center gap-3">
      <span>No photos match the selected filters.</span>
      <button
        type="button"
        class="text-xs underline bg-transparent border-0 p-0 text-inherit cursor-pointer"
        @click="clearFilters"
      >
        Clear filters
      </button>
    </div>

    <div v-else class="py-8 text-sm op50">
      { no photos yet }
    </div>
  </div>
</template>
