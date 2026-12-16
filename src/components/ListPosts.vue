<script setup lang="ts">
import type { PostSummary } from '#shared/atproto'
import type { Post } from '~/types'
import IconChat from '~icons/ri/chat-1-line'
import IconAlert from '~icons/ri/error-warning-line'
import { formatDate } from '~/logics'
import {
  extractPostSlug,
  getPayloadCachedData,
  prefetchPostDetail,
  recordCacheFresh,
  revalidateIfStale,
} from '~/logics/cache'

const props = defineProps<{
  type?: string
  posts?: Post[]
  extra?: Post[]
}>()

const NuxtLink = resolveComponent('NuxtLink')
const nuxtApp = useNuxtApp()
const POSTS_STALE_MS = 60_000
const cacheKey = computed(() => `posts-list:${props.type || 'blog'}`)

const { data: catalog, status, error, refresh } = await useFetch<{ items: PostSummary[] }>('/api/posts', {
  key: () => cacheKey.value,
  lazy: true,
  getCachedData: getPayloadCachedData,
  query: computed(() => ({ type: props.type || 'blog' })),
})
const routes = computed<Post[]>(() => (catalog.value?.items ?? [])
  .filter(i => i.publishedAt)
  .map(i => ({
    path: i.path,
    title: i.title,
    date: i.publishedAt,
    lang: i.lang,
    desc: i.description,
    duration: i.duration,
    place: i.place,
    commentCount: i.commentCount,
  })))

const posts = computed(() =>
  [...(props.posts || routes.value), ...props.extra || []]
    .sort((a, b) => +new Date(b.date) - +new Date(a.date)),
)
const isLoading = computed(() =>
  !props.posts
  && !posts.value.length
  && !error.value
  && (status.value === 'pending' || status.value === 'idle'),
)

let lastStatusKey = cacheKey.value
watch(status, (next, prev) => {
  const currentKey = cacheKey.value
  const sameKey = currentKey === lastStatusKey
  lastStatusKey = currentKey
  if (sameKey && prev === 'pending' && next === 'success' && !error.value && catalog.value)
    recordCacheFresh(currentKey, catalog.value)
}, { flush: 'sync' })

function maybeRevalidate(key = cacheKey.value) {
  if (props.posts || !catalog.value || status.value === 'pending')
    return
  void revalidateIfStale(key, async () => {
    if (cacheKey.value !== key)
      return false
    await refresh()
    return !error.value
  }, POSTS_STALE_MS)
}

onMounted(() => {
  maybeRevalidate()
})

watch(cacheKey, (nextKey) => {
  if (!import.meta.client)
    return
  void nextTick(() => maybeRevalidate(nextKey))
})

function warmPostDetail(post: Post) {
  if (post.path.includes('://') || !post.path.startsWith('/posts/'))
    return
  const slug = extractPostSlug(post.path)
  if (slug)
    void prefetchPostDetail(slug, nuxtApp)
}

useIntervalFn(() => {
  if (!props.posts && document.visibilityState === 'visible')
    void refresh()
}, 30_000)

const getYear = (a: Date | string | number) => new Date(a).getUTCFullYear()
const isFuture = (a?: Date | string | number) => a && new Date(a) > new Date()
const isSameYear = (a?: Date | string | number, b?: Date | string | number) => a && b && getYear(a) === getYear(b)
function isSameGroup(a: Post, b?: Post) {
  return (isFuture(a.date) === isFuture(b?.date)) && isSameYear(a.date, b?.date)
}

function getPostLinkProps(post: Post) {
  return post.path.includes('://')
    ? { href: post.path, target: '_blank', rel: 'noopener noreferrer' }
    : { to: post.path }
}

function getGroupName(p: Post) {
  if (isFuture(p.date))
    return 'Upcoming'
  return getYear(p.date)
}
</script>

<template>
  <ul>
    <div v-if="!props.posts && error && !posts.length" role="alert" class="py-6 text-sm text-red-600 dark:text-red-400 flex items-center gap-3">
      <IconAlert class="inline-block w-[1.15em] h-[1.15em] shrink-0" aria-hidden="true" />
      <span>Failed to load posts.</span>
      <button
        type="button"
        class="text-xs underline bg-transparent border-0 p-0 text-inherit cursor-pointer"
        @click="refresh()"
      >
        Retry
      </button>
    </div>

    <PageLoading v-else-if="isLoading" variant="list" label="Loading posts" />

    <template v-else-if="!posts.length">
      <div py2 op50>
        { nothing here yet }
      </div>
    </template>

    <template v-for="(route, idx) in posts" :key="route.path">
      <div
        v-if="!isSameGroup(route, posts[idx - 1])"
        select-none relative h20 pointer-events-none slide-enter
        :style="{
          '--enter-stage': idx - 2,
          '--enter-step': '60ms',
        }"
      >
        <span text-8em color-transparent absolute left--3rem top--2rem font-bold text-stroke-2 text-stroke-hex-aaa op10>{{ getGroupName(route) }}</span>
      </div>
      <div
        class="post-list-entry slide-enter"
        :class="idx >= 12 ? 'post-list-entry-deferred' : ''"
        :style="{
          '--enter-stage': idx,
          '--enter-step': '60ms',
        }"
      >
        <component
          :is="route.path.includes('://') ? 'a' : NuxtLink"
          v-bind="getPostLinkProps(route)"
          class="item block font-normal mb-6 mt-2 no-underline"
          @pointerenter="warmPostDetail(route)"
          @pointerdown="warmPostDetail(route)"
          @focus="warmPostDetail(route)"
        >
          <li class="no-underline" flex="~ col md:row gap-2 md:items-center">
            <div class="title text-lg leading-1.2em" flex="~ gap-2 wrap">
              <span align-middle class="inline-block">{{ route.title }}</span>
              <span
                v-if="route.redirect"
                align-middle op50 flex-none text-xs ml--1.5
                i-carbon-arrow-up-right
                title="External"
              />
            </div>

            <div flex="~ gap-3 items-center">
              <span
                v-if="route.inperson"
                align-middle op50 flex-none
                i-ri:group-2-line
                title="In person"
              />
              <span
                v-if="route.recording || route.video"
                align-middle op50 flex-none
                i-ri:film-line
                title="Provided in video"
              />
              <span
                v-if="route.radio"
                align-middle op50 flex-none
                i-ri:radio-line
                title="Provided in radio"
              />

              <span text-sm op50 ws-nowrap>
                {{ formatDate(route.date, true) }}
              </span>
              <span v-if="route.duration" text-sm op40 ws-nowrap>{{ route.duration }}</span>
              <span v-if="route.commentCount" text-xs op45 ws-nowrap inline-flex items-center gap-1 font-mono>
                <IconChat class="inline-block w-[1.15em] h-[1.15em] align-text-bottom" aria-hidden="true" /> {{ route.commentCount }}
              </span>
              <span v-if="route.platform" text-sm op40 ws-nowrap>{{ route.platform }}</span>
              <span v-if="route.place" text-sm op40 ws-nowrap md:hidden>{{ route.place }}</span>
            </div>
          </li>
          <div v-if="route.place" op50 text-sm hidden mt--2 md:block>
            {{ route.place }}
          </div>
        </component>
      </div>
    </template>
  </ul>
</template>

<style scoped>
.post-list-entry-deferred {
  content-visibility: auto;
  contain-intrinsic-size: auto 72px;
}
</style>
