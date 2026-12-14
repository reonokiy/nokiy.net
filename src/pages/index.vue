<script setup lang="ts">
const frontmatter = {
  title: 'nokiy.net',
  display: '',
  art: 'dots',
  noNav: true,
}

useHead({
  title: 'nokiy.net',
})

useSeoMeta({
  description: 'Personal log and notes by @reonokiy',
  ogTitle: 'nokiy.net',
  ogDescription: 'Personal log and notes by @reonokiy',
  ogImage: 'https://nokiy.net/og.png',
  ogUrl: 'https://nokiy.net/',
})
</script>

<template>
  <WrapperPost :frontmatter="frontmatter">
    <PostBody>
      <MixedTimeline />
    </PostBody>
  </WrapperPost>
</template>
