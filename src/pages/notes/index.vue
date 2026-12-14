<script setup lang="ts">
const frontmatter = {
  title: 'Notes - Nokiy',
  display: '',
  art: 'dots',
  noNav: true,
}

useHead({
  title: 'Notes - Nokiy',
})

useSeoMeta({
  description: 'Daily notes by Nokiy',
  ogTitle: 'Notes - Nokiy',
  ogDescription: 'Daily notes by Nokiy',
  ogUrl: 'https://nokiy.net/notes',
})
</script>

<template>
  <WrapperPost :frontmatter="frontmatter">
    <PostBody>
      <NoteStream />
    </PostBody>
  </WrapperPost>
</template>
