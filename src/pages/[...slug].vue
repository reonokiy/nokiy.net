<script setup lang="ts">
const route = useRoute()
const { data: page } = await useAsyncData(() => `page:${route.path}`, async () => {
  const source = await queryCollection('pages').path(route.path).first()
  if (!source)
    return source
  const { rawbody: _rawbody, ...page } = source
  return page
})
if (!page.value && import.meta.server)
  setResponseStatus(404)
const frontmatter = computed(() => page.value || { title: '404 - Page not found', noNav: true })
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
      <p v-else>
        404 — Page not found.
      </p>
    </PostBody>
  </WrapperPost>
</template>
