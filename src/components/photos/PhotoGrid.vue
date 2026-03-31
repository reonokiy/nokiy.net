<script setup lang="ts">
import type { Photo } from '../../../photos/data'

defineProps<{
  photos: Photo[]
}>()

function placeholderStyle(photo: Photo) {
  if (!photo.placeholder)
    return {}
  return {
    backgroundImage: `url(${photo.placeholder})`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    filter: 'blur(20px)',
    transform: 'scale(1.1)',
  }
}
</script>

<template>
  <div class="photos columns-1 sm:columns-2 gap-4" max-w-prose mx-auto px-4>
    <div
      v-for="photo, idx in photos"
      :key="idx"
      mb-4 break-inside-avoid relative overflow-hidden
      :style="photo.width && photo.height ? { aspectRatio: `${photo.width}/${photo.height}` } : {}"
    >
      <div
        v-if="photo.placeholder"
        absolute inset-0
        :style="placeholderStyle(photo)"
      />
      <img
        :src="photo.url"
        :alt="photo.text"
        :width="photo.width"
        :height="photo.height"
        loading="lazy"
        w-full h-full relative
        style="opacity:0;transition:opacity 0.4s ease"
        @load="($event.target as HTMLElement).style.opacity = '1'"
      >
    </div>
  </div>
</template>
