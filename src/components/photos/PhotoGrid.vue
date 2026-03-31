<script setup lang="ts">
import type { Photo } from '../../../photos/data'
import { blurhashToGradientCssObject } from '@unpic/placeholder'

defineProps<{
  photos: Photo[]
  view?: 'cover' | 'contain'
}>()
</script>

<template>
  <div class="photos columns-1 sm:columns-2 gap-4" max-w-prose mx-auto px-4>
    <div v-for="photo, idx in photos" :key="idx" mb-4 break-inside-avoid>
      <img
        :src="photo.url"
        :alt="photo.text"
        :data-photo-index="idx"
        :style="photo.blurhash ? blurhashToGradientCssObject(photo.blurhash) as any : ''"
        loading="lazy"
        w-full
        block
      >
    </div>
  </div>
</template>
