<script setup lang="ts">
const frontmatter = {
  title: 'Blog - Nokiy',
  display: '',
  art: 'dots',
}

useHead({
  title: 'Blog - Nokiy',
})

useSeoMeta({
  ogTitle: 'Blog - Nokiy',
  ogUrl: 'https://nokiy.net/posts',
})
</script>

<template>
  <WrapperPost :frontmatter="frontmatter">
    <PostBody>
      <ListPosts type="blog" />
    </PostBody>
  </WrapperPost>
</template>
