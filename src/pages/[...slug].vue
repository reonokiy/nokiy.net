<script setup lang="ts">
import { getPayloadCachedData } from '~/logics/cache'

const route = useRoute()
const { data: page, status } = await useAsyncData(
  () => `page:${route.path}`,
  async () => {
    const source = await queryCollection('pages').path(route.path).first()
    if (!source)
      return source
    const { rawbody: _rawbody, ...page } = source
    return page
  },
  { lazy: true, getCachedData: getPayloadCachedData },
)
if (!page.value && import.meta.server)
  setResponseStatus(404)
const isLoading = computed(() => !page.value && (status.value === 'pending' || status.value === 'idle'))
const frontmatter = computed(() => {
  if (page.value)
    return page.value
  if (isLoading.value)
    return { title: 'Nokiy', display: '', art: 'dots' }
  return { title: '404 - Page not found', noNav: true }
})
const fullWidth = computed(() => route.path === '/photos')
provide('page-toc', computed(() => page.value?.body?.toc?.links || []))
useHead(() => ({ title: frontmatter.value.title }))
useSeoMeta({
  description: () => page.value?.description,
  ogTitle: () => page.value?.title,
  ogDescription: () => page.value?.description,
  ogImage: () => page.value?.image || (route.path.startsWith('/posts/') ? `https://nokiy.net/og/${route.path.split('/').pop()}.png` : undefined),
  ogUrl: () => `https://nokiy.net${route.path}`,
})
</script>

<template>
  <WrapperPost :frontmatter="frontmatter">
    <PostBody :full-width="fullWidth">
      <ContentRenderer v-if="page" :value="page" />
      <PageLoading v-else-if="isLoading" variant="article" label="Loading page" />
      <p v-else>
        404 — Page not found.
      </p>
    </PostBody>
  </WrapperPost>
</template>
