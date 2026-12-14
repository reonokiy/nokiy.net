<script setup lang="ts">
import type { PhotoItem } from '#shared/atproto'
import { usePreferences } from '~/logics'

defineProps<{
  photos: PhotoItem[]
}>()

const { galleryView } = usePreferences()
</script>

<template>
  <div class="photos flex gap-4 py-3 w-screen of-x-scroll ml-[calc(calc(min(65ch,100vw)-100vw)/2-1.75rem)] px10">
    <div v-for="(photo, idx) in photos" :key="photo.rkey" :lang="photo.lang">
      <img
        :src="photo.url"
        :alt="photo.caption || photo.rkey"
        :data-photo-index="idx"
        loading="lazy"
        decoding="async"
        w-full
        :class="galleryView === 'contain' ? 'object-contain sm:aspect-square' : 'object-cover aspect-square'"
        min-w-80 max-w-80
      >
      <div v-if="photo.caption" class="text-sm op75 mt2">
        {{ photo.caption }}
      </div>
    </div>
  </div>
</template>
