<script setup lang="ts">
import type { NoteItem, TimelineItem, TimelineKind } from '#shared/atproto'
import IconArticle from '~icons/ri/article-line'
import IconAttachment from '~icons/ri/attachment-2'
import IconCamera from '~icons/ri/camera-3-line'
import IconChat from '~icons/ri/chat-1-line'
import IconNotes from '~icons/ri/chat-quote-line'
import IconForward from '~icons/ri/corner-up-right-line'
import IconAlert from '~icons/ri/error-warning-line'
import IconImage from '~icons/ri/image-line'
import IconLoader from '~icons/ri/loader-4-line'
import IconMapPin from '~icons/ri/map-pin-line'
import { formatDate } from '~/logics'
import {
  getPayloadCachedData,
  prefetchNoteDetail,
  prefetchPhotosGallery,
  prefetchPostDetail,
  recordCacheFresh,
  revalidateIfStale,
} from '~/logics/cache'
import { getTimelineItemYear, isSameTimelineYear, shouldShowTimelineKindIcon } from '~/logics/timeline'

type FilterTab = 'all' | TimelineKind

const route = useRoute()
const nuxtApp = useNuxtApp()

const activeKind = computed<FilterTab>(() => {
  const raw = typeof route.query.type === 'string' ? route.query.type.trim() : 'all'
  if (raw === 'post' || raw === 'note' || raw === 'photo')
    return raw
  return 'all'
})

const PAGE_SIZE = 30
const TIMELINE_STALE_MS = 30_000
const cacheKey = computed(() => `timeline:${activeKind.value}`)
const extraItemsByKind = useState<Record<string, TimelineItem[]>>('timeline-extra-items', () => ({}))
const extraItems = computed(() => extraItemsByKind.value[activeKind.value] ?? [])
const loadingMore = ref(false)

const { data, status, error, refresh } = await useFetch<{
  items: TimelineItem[]
  total: number
}>('/api/timeline', {
  key: () => cacheKey.value,
  lazy: true,
  getCachedData: getPayloadCachedData,
  query: computed(() => ({
    kind: activeKind.value,
    limit: PAGE_SIZE,
    offset: 0,
  })),
  watch: [activeKind],
})

const items = computed(() => {
  const base = data.value?.items ?? []
  const extras = extraItems.value
  if (!extras.length)
    return base
  const seen = new Set(base.map(item => item.id))
  return [...base, ...extras.filter(item => !seen.has(item.id))]
})
const isLoading = computed(() => !items.value.length && !error.value && (status.value === 'pending' || status.value === 'idle'))
const total = computed(() => data.value?.total ?? 0)
const hasMore = computed(() => items.value.length < total.value)

let lastStatusKey = cacheKey.value
watch(status, (next, prev) => {
  const currentKey = cacheKey.value
  const sameKey = currentKey === lastStatusKey
  lastStatusKey = currentKey
  if (sameKey && prev === 'pending' && next === 'success' && !error.value && data.value)
    recordCacheFresh(currentKey, data.value)
}, { flush: 'sync' })

function maybeRevalidate(key = cacheKey.value) {
  if (!data.value || status.value === 'pending')
    return
  void revalidateIfStale(key, async () => {
    if (cacheKey.value !== key)
      return false
    await refresh()
    return !error.value
  }, TIMELINE_STALE_MS)
}

onMounted(() => {
  maybeRevalidate()
})

watch(cacheKey, (nextKey) => {
  if (!import.meta.client)
    return
  void nextTick(() => maybeRevalidate(nextKey))
})

useIntervalFn(() => {
  if (document.visibilityState === 'visible')
    void refresh()
}, 30_000)

async function loadMore() {
  if (loadingMore.value || !hasMore.value)
    return
  const kind = activeKind.value
  const offset = items.value.length
  loadingMore.value = true
  try {
    const res = await $fetch<{ items: TimelineItem[] }>('/api/timeline', {
      query: {
        kind,
        limit: PAGE_SIZE,
        offset,
      },
    })
    const existing = extraItemsByKind.value[kind] ?? []
    const seen = new Set([
      ...(activeKind.value === kind ? (data.value?.items ?? []) : []).map(item => item.id),
      ...existing.map(item => item.id),
    ])
    const appended = (res.items ?? []).filter(item => !seen.has(item.id))
    if (appended.length)
      extraItemsByKind.value[kind] = [...existing, ...appended]
  }
  finally {
    loadingMore.value = false
  }
}

function formatPhotoSummary(count: number) {
  return count === 1 ? 'Shared 1 photo' : `Shared ${count} photos`
}

function formatLocationSummary(locations: string[]) {
  if (locations.length <= 2)
    return locations.join(', ')
  return `${locations.slice(0, 2).join(', ')} +${locations.length - 2}`
}

function formatNoteMediaSummary(media: NoteItem['media']): string {
  if (!media.length)
    return 'Shared a note'
  const images = media.filter(item => item.kind === 'image').length
  const videos = media.filter(item => item.kind === 'video').length
  if (images === media.length)
    return images === 1 ? 'Shared 1 image' : `Shared ${images} images`
  if (videos === media.length)
    return videos === 1 ? 'Shared 1 video' : `Shared ${videos} videos`
  return media.length === 1 ? 'Shared 1 attachment' : `Shared ${media.length} attachments`
}

function formatNotePreview(note: NoteItem): string {
  const text = note.excerpt.trim()
  if (!text)
    return formatNoteMediaSummary(note.media)
  return text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text
}

function noteMediaHint(note: NoteItem): { kind: 'image' | 'attachment', label: string } | null {
  if (!note.media.length || !note.excerpt.trim())
    return null
  const images = note.media.filter(item => item.kind === 'image').length
  const videos = note.media.filter(item => item.kind === 'video').length
  if (images === note.media.length)
    return { kind: 'image', label: images === 1 ? '1 image' : `${images} images` }
  if (videos === note.media.length)
    return { kind: 'attachment', label: videos === 1 ? '1 video' : `${videos} videos` }
  return { kind: 'attachment', label: note.media.length === 1 ? '1 attachment' : `${note.media.length} attachments` }
}
</script>

<template>
  <section class="mixed-timeline">
    <div v-if="error && !items.length" role="alert" class="py-8 text-sm text-red-600 dark:text-red-400 flex items-center gap-3">
      <IconAlert class="inline-block w-[1.15em] h-[1.15em] shrink-0" aria-hidden="true" />
      <span>Failed to load timeline.</span>
      <button
        type="button"
        class="text-xs underline bg-transparent border-0 p-0 text-inherit cursor-pointer"
        @click="refresh()"
      >
        Retry
      </button>
    </div>

    <PageLoading v-else-if="isLoading" variant="timeline" label="Loading timeline" />

    <div v-else-if="items.length">
      <template v-for="(item, idx) in items" :key="item.id">
        <div
          v-if="!isSameTimelineYear(item, items[idx - 1])"
          select-none relative h20 pointer-events-none slide-enter
          :style="{
            '--enter-stage': Math.min(idx, 12) - 2,
            '--enter-step': '60ms',
          }"
        >
          <span text-8em color-transparent absolute left--3rem top--2rem font-bold text-stroke-2 text-stroke-hex-aaa op10>
            {{ getTimelineItemYear(item) }}
          </span>
        </div>

        <div
          class="slide-enter"
          :style="{
            '--enter-stage': Math.min(idx, 12),
            '--enter-step': '60ms',
          }"
        >
          <!-- Compact Note Summary Entry -->
          <NuxtLink
            v-if="item.kind === 'note'"
            :to="item.note.path"
            class="item block font-normal mb-6 mt-2 no-underline"
            @pointerenter="prefetchNoteDetail(item.note.rkey, nuxtApp)"
            @pointerdown="prefetchNoteDetail(item.note.rkey, nuxtApp)"
            @focus="prefetchNoteDetail(item.note.rkey, nuxtApp)"
          >
            <div class="pl-7 md:pl-0" flex="~ col md:row gap-2 md:items-center">
              <div class="title relative text-lg leading-1.2em min-w-0" flex="~ gap-2 items-center">
                <span
                  v-if="shouldShowTimelineKindIcon(item, items[idx - 1])"
                  class="timeline-kind-icon"
                  title="Note"
                >
                  <IconNotes class="inline-block w-[1em] h-[1em] shrink-0 op65" aria-hidden="true" />
                </span>
                <span class="truncate">{{ formatNotePreview(item.note) }}</span>
              </div>

              <div flex="~ gap-3 items-center wrap shrink-0">
                <time :datetime="item.note.createdAt" text-sm op50 ws-nowrap>
                  {{ formatDate(item.note.createdAt, true) }}
                </time>
                <span
                  v-if="item.note.forwarded || item.note.forwardedFrom"
                  text-xs op50 ws-nowrap inline-flex items-center gap-1 min-w-0 max-w-full
                  :title="item.note.forwardedFrom ? `Forwarded from ${item.note.forwardedFrom}` : 'Forwarded'"
                >
                  <IconForward class="inline-block w-[1.05em] h-[1.05em] shrink-0" aria-hidden="true" />
                  <span class="min-w-0 max-w-36 truncate">{{ item.note.forwardedFrom || 'Forwarded' }}</span>
                </span>
                <span
                  v-if="noteMediaHint(item.note)"
                  text-sm op40 ws-nowrap inline-flex items-center gap-1
                >
                  <IconImage
                    v-if="noteMediaHint(item.note)!.kind === 'image'"
                    class="inline-block w-[1em] h-[1em] shrink-0"
                    aria-hidden="true"
                  />
                  <IconAttachment
                    v-else
                    class="inline-block w-[1em] h-[1em] shrink-0"
                    aria-hidden="true"
                  />
                  <span>{{ noteMediaHint(item.note)!.label }}</span>
                </span>
                <span
                  v-if="item.note.commentCount"
                  text-xs op45 ws-nowrap inline-flex items-center gap-1
                >
                  <IconChat class="inline-block w-[1.15em] h-[1.15em] align-text-bottom" aria-hidden="true" /> {{ item.note.commentCount }}
                </span>
              </div>
            </div>
          </NuxtLink>

          <!-- Article Post Entry -->
          <NuxtLink
            v-else-if="item.kind === 'post'"
            :to="item.post.path"
            class="item block font-normal mb-6 mt-2 no-underline"
            @pointerenter="prefetchPostDetail(item.post.slug, nuxtApp)"
            @pointerdown="prefetchPostDetail(item.post.slug, nuxtApp)"
            @focus="prefetchPostDetail(item.post.slug, nuxtApp)"
          >
            <div class="pl-7 md:pl-0" flex="~ col md:row gap-2 md:items-center">
              <div class="title relative text-lg leading-1.2em" flex="~ gap-2 wrap">
                <span
                  v-if="shouldShowTimelineKindIcon(item, items[idx - 1])"
                  class="timeline-kind-icon"
                  title="Post"
                >
                  <IconArticle class="inline-block w-[1em] h-[1em] shrink-0 op65" aria-hidden="true" />
                </span>
                <span align-middle class="inline-block">{{ item.post.title }}</span>
              </div>

              <div flex="~ gap-3 items-center">
                <span text-sm op50 ws-nowrap>
                  {{ formatDate(item.post.publishedAt, true) }}
                </span>
                <span v-if="item.post.duration" text-sm op40 ws-nowrap>{{ item.post.duration }}</span>
                <span
                  v-if="item.post.commentCount"
                  text-xs op45 ws-nowrap inline-flex items-center gap-1
                >
                  <IconChat class="inline-block w-[1.15em] h-[1.15em] align-text-bottom" aria-hidden="true" /> {{ item.post.commentCount }}
                </span>
              </div>
            </div>
          </NuxtLink>

          <!-- Daily Photo Summary Entry -->
          <NuxtLink
            v-else
            :to="item.photos.path"
            class="item block font-normal mb-6 mt-2 no-underline"
            @pointerenter="prefetchPhotosGallery(nuxtApp)"
            @pointerdown="prefetchPhotosGallery(nuxtApp)"
            @focus="prefetchPhotosGallery(nuxtApp)"
          >
            <div class="pl-7 md:pl-0" flex="~ col md:row gap-2 md:items-center">
              <div class="title relative text-lg leading-1.2em" flex="~ gap-2 items-center wrap">
                <span
                  v-if="shouldShowTimelineKindIcon(item, items[idx - 1])"
                  class="timeline-kind-icon"
                  title="Photos"
                >
                  <IconCamera class="inline-block w-[1em] h-[1em] shrink-0 op65" aria-hidden="true" />
                </span>
                <span>{{ formatPhotoSummary(item.photos.count) }}</span>
              </div>

              <div flex="~ gap-3 items-center wrap">
                <time :datetime="item.photos.date" text-sm op50 ws-nowrap>
                  {{ formatDate(item.photos.date, true) }}
                </time>
                <span
                  v-if="item.photos.locations.length"
                  text-sm op40 ws-nowrap inline-flex items-center gap-1
                >
                  <IconMapPin class="inline-block w-[1em] h-[1em] shrink-0" aria-hidden="true" />
                  <span>{{ formatLocationSummary(item.photos.locations) }}</span>
                </span>
              </div>
            </div>
          </NuxtLink>
        </div>
      </template>
    </div>

    <p v-else class="py-2 op50">
      { nothing here yet }
    </p>

    <div v-if="hasMore" class="pt-4">
      <button
        type="button"
        :disabled="loadingMore"
        class="px-3.5 py-1.5 text-sm rounded border border-zinc-200 dark:border-zinc-800 hover:border-zinc-400 dark:hover:border-zinc-600 text-[var(--fg)] hover:text-[var(--fg-deep)] bg-transparent cursor-pointer inline-flex items-center gap-1.5 transition-colors"
        @click="loadMore"
      >
        <IconLoader v-if="loadingMore" class="inline-block w-[1.1em] h-[1.1em] animate-spin" aria-hidden="true" />
        <span>{{ loadingMore ? 'Loading...' : 'Load more' }}</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.timeline-kind-icon {
  position: absolute;
  top: 0;
  left: -1.75rem;
  width: 1.25rem;
  height: 1.2em;
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
}

@media (min-width: 768px) {
  .timeline-kind-icon {
    left: -2.25rem;
    justify-content: flex-end;
  }
}
</style>
