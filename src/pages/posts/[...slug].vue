<script setup lang="ts">
import type { PostDetail } from '#shared/atproto'
import { buildPostTargetKey, normalizeSlug } from '#shared/atproto'
import { findCachedPostSummary, getPayloadCachedData } from '~/logics/cache'

const route = useRoute()
const nuxtApp = useNuxtApp()

const slug = computed(() => {
  const param = route.params.slug
  const raw = Array.isArray(param) ? param.join('/') : String(param || '')
  return normalizeSlug(raw)
})

const { data: post, status, error, refresh } = await useFetch<PostDetail>(
  () => `/api/posts/${slug.value.split('/').map(encodeURIComponent).join('/')}`,
  {
    key: () => `post:${slug.value}`,
    lazy: true,
    getCachedData: getPayloadCachedData,
    watch: [slug],
  },
)

if (error.value && import.meta.server) {
  const statusCode = error.value.statusCode || 404
  setResponseStatus(statusCode)
}

const isLoading = computed(() => !post.value && !error.value && (status.value === 'pending' || status.value === 'idle'))
const cachedSummary = computed(() => findCachedPostSummary(slug.value, nuxtApp))
const targetKey = computed(() => buildPostTargetKey(slug.value))

provide('page-toc', computed(() => post.value?.toc ?? []))

const frontmatter = computed(() => {
  const p = post.value
  if (p) {
    return {
      title: p.title,
      display: p.title,
      subtitle: p.subtitle,
      description: p.description,
      date: p.publishedAt,
      duration: p.duration,
      lang: p.lang,
      art: p.art || 'dots',
      place: p.place,
      placeLink: p.placeLink,
      backLink: '/posts',
      bskyPostUri: p.bskyPostUri,
      bskyPostCid: p.bskyPostCid,
      commentCount: p.commentCount,
      targetKey: targetKey.value,
      transitionKey: `post:${slug.value}`,
    }
  }
  if (isLoading.value) {
    const cached = cachedSummary.value
    if (cached) {
      return {
        title: cached.title,
        display: cached.title,
        subtitle: cached.subtitle,
        description: cached.description,
        date: cached.publishedAt,
        duration: cached.duration,
        lang: cached.lang,
        art: cached.art || 'dots',
        place: cached.place,
        placeLink: cached.placeLink,
        commentCount: cached.commentCount,
        backLink: '/posts',
        transitionKey: `post:${slug.value}`,
      }
    }
    return { title: 'Blog - Nokiy', display: '', art: 'dots', backLink: '/posts' }
  }
  return { title: '404 - Page not found', noNav: true }
})

useHead(() => ({
  title: post.value?.title || (isLoading.value ? (cachedSummary.value?.title || 'Blog - Nokiy') : '404 - Page not found'),
}))

useSeoMeta({
  description: () => post.value?.description,
  ogTitle: () => post.value?.title,
  ogDescription: () => post.value?.description,
  ogImage: () => post.value?.ogImageUrl ? `https://nokiy.net${post.value.ogImageUrl}` : undefined,
  ogUrl: () => `https://nokiy.net${route.path}`,
})
</script>

<template>
  <WrapperPost :frontmatter="frontmatter">
    <PostBody>
      <template v-if="post">
        <TableOfContents v-if="post.toc?.length" />
        <div v-html="post.renderedHtml" />
      </template>
      <PageLoading v-else-if="isLoading" variant="article" label="Loading post" />
      <div v-else-if="error && error.statusCode && error.statusCode >= 500" role="alert" class="py-8">
        <p class="text-red-600 dark:text-red-400">
          Failed to load post. Please try again.
        </p>
        <button
          type="button"
          class="px-3 py-1.5 text-sm rounded border border-zinc-300 dark:border-zinc-700 bg-transparent cursor-pointer text-inherit hover:border-zinc-500 transition"
          @click="refresh()"
        >
          Retry
        </button>
      </div>
      <p v-else>
        404 — Page not found.
      </p>
    </PostBody>
  </WrapperPost>
</template>
