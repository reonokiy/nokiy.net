<script setup lang="ts">
definePageMeta({
  path: '/posts/:id([a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})',
})

const route = useRoute()
const { data: page, error, refresh } = await useFetch(() => `/api/documents/${route.params.id}`)
if (error.value && import.meta.server)
  throw createError({ statusCode: error.value.statusCode || 503, statusMessage: error.value.statusCode === 404 ? 'Document not found' : 'Document temporarily unavailable' })
const visible = computed(() => error.value ? undefined : page.value)
provide('page-toc', computed(() => visible.value?.toc || []))
useSeoMeta({
  title: () => visible.value?.title || '文档暂时无法加载',
  ogTitle: () => visible.value?.title,
  ogUrl: () => `https://nokiy.net${route.path}`,
})
useIntervalFn(() => {
  if (document.visibilityState === 'visible')
    refresh()
}, 30_000)
</script>

<template>
  <WrapperPost :frontmatter="{ title: visible?.title || '文档暂时无法加载', lang: visible?.lang || 'zh', date: visible?.date, backLink: '/posts' }">
    <PostBody>
      <template v-if="visible">
        <!-- HTML is generated on the server by MarkdownIt with raw HTML disabled. -->
        <div v-html="visible.html" />
      </template>
      <p v-else role="status">
        文档已不可用或暂时无法加载，请稍后重试。
      </p>
    </PostBody>
  </WrapperPost>
</template>
