<script setup lang="ts">
import type { NoteItem } from '#shared/atproto'
import IconClose from '~icons/ri/close-line'
import IconAlert from '~icons/ri/error-warning-line'
import IconHashtag from '~icons/ri/hashtag'
import IconLoader from '~icons/ri/loader-4-line'
import { formatDate } from '~/logics'
import { getPayloadCachedData } from '~/logics/cache'

const route = useRoute()
const router = useRouter()

const activeTag = computed(() =>
  typeof route.query.tag === 'string' && route.query.tag.trim() ? route.query.tag.trim() : undefined,
)

const PAGE_SIZE = 30
const extraItems = ref<NoteItem[]>([])
const loadingMore = ref(false)

const { data, status, error, refresh } = await useFetch<{
  items: NoteItem[]
  total: number
}>('/api/notes', {
  key: () => `notes:${activeTag.value || 'all'}`,
  lazy: true,
  getCachedData: getPayloadCachedData,
  query: computed(() => ({
    tag: activeTag.value,
    limit: PAGE_SIZE,
    offset: 0,
  })),
  watch: [activeTag],
})

const items = computed(() => [...(data.value?.items ?? []), ...extraItems.value])
const total = computed(() => data.value?.total ?? 0)
const hasMore = computed(() => items.value.length < total.value)

watch(activeTag, () => {
  extraItems.value = []
})

function selectTag(tag?: string) {
  const next = tag && activeTag.value !== tag ? tag : undefined
  void router.push({
    path: '/notes',
    query: next ? { tag: next } : {},
  })
}

async function loadMore() {
  if (loadingMore.value || !hasMore.value)
    return
  loadingMore.value = true
  try {
    const res = await $fetch<{ items: NoteItem[] }>('/api/notes', {
      query: {
        tag: activeTag.value,
        limit: PAGE_SIZE,
        offset: items.value.length,
      },
    })
    extraItems.value.push(...(res.items ?? []))
  }
  finally {
    loadingMore.value = false
  }
}

const getYear = (iso: string) => new Date(iso).getUTCFullYear()

function isSameYear(a?: string, b?: string) {
  return Boolean(a && b && getYear(a) === getYear(b))
}

function isSameDay(a?: string, b?: string) {
  return Boolean(a && b && isSameYear(a, b) && formatDate(a, true) === formatDate(b, true))
}
</script>

<template>
  <section class="note-stream">
    <div
      v-if="activeTag"
      class="mb-6 flex items-center gap-2 text-xs"
    >
      <button
        type="button"
        aria-label="Clear tag filter"
        class="inline-flex items-center gap-1 px-2 py-0.5 rounded border-0 transition cursor-pointer bg-zinc:15 text-[var(--fg-deeper)] op100 font-medium"
        @click="selectTag(undefined)"
      >
        <IconHashtag class="inline-block w-[1.05em] h-[1.05em] shrink-0" aria-hidden="true" />
        <span>{{ activeTag }}</span>
        <IconClose class="inline-block w-[1.05em] h-[1.05em] shrink-0 opacity-65" aria-hidden="true" />
      </button>
    </div>

    <div v-if="error" role="alert" class="py-8 text-sm text-red-600 dark:text-red-400 flex items-center gap-3">
      <IconAlert class="inline-block w-[1.15em] h-[1.15em] shrink-0" aria-hidden="true" />
      <span>Failed to load notes.</span>
      <button
        type="button"
        class="text-xs underline bg-transparent border-0 p-0 text-inherit cursor-pointer"
        @click="refresh()"
      >
        Retry
      </button>
    </div>

    <PageLoading v-else-if="(status === 'pending' || status === 'idle') && !items.length" variant="notes" :count="3" label="Loading notes" />

    <div v-else-if="items.length">
      <template v-for="(item, idx) in items" :key="item.rkey">
        <div
          v-if="!isSameYear(item.createdAt, items[idx - 1]?.createdAt)"
          select-none relative h20 pointer-events-none slide-enter
          :class="idx > 0 ? 'mt-8' : ''"
          :style="{
            '--enter-stage': Math.min(idx, 12) - 2,
            '--enter-step': '60ms',
          }"
        >
          <span text-8em color-transparent absolute left--3rem top--2rem font-bold text-stroke-2 text-stroke-hex-aaa op10>
            {{ getYear(item.createdAt) }}
          </span>
        </div>

        <div
          class="slide-enter"
          :class="!isSameYear(item.createdAt, items[idx - 1]?.createdAt)
            ? 'mt-1'
            : isSameDay(item.createdAt, items[idx - 1]?.createdAt)
              ? 'mt-6'
              : 'mt-9'"
          :style="{
            '--enter-stage': Math.min(idx, 12),
            '--enter-step': '60ms',
          }"
        >
          <NoteCard
            :note="item"
            :show-date="!isSameDay(item.createdAt, items[idx - 1]?.createdAt)"
            @select-tag="selectTag"
          />
        </div>
      </template>
    </div>

    <p v-else class="py-2 op50">
      { no notes yet }
    </p>

    <div v-if="hasMore" class="mt-8 sm:pl-[5rem]">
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
