<script setup lang="ts">
const frontmatter = {
  title: 'Photos - Nokiy',
  description: 'Photos by Nokiy',
  display: '',
  art: 'dots',
}

useHead({
  title: 'Photos - Nokiy',
})

useSeoMeta({
  description: 'Photos by Nokiy',
  ogTitle: 'Photos - Nokiy',
  ogDescription: 'Photos by Nokiy',
  ogUrl: 'https://nokiy.net/photos',
})
</script>

<template>
  <WrapperPost :frontmatter="frontmatter">
    <PostBody :full-width="true">
      <PhotoGalleryAll />
    </PostBody>
  </WrapperPost>
</template>
