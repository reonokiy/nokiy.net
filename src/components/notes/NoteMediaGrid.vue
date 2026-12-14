<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { NoteMediaItem } from '#shared/atproto'
import IconPrev from '~icons/ri/arrow-left-s-line'
import IconNext from '~icons/ri/arrow-right-s-line'
import IconAttachment from '~icons/ri/attachment-2'
import IconClose from '~icons/ri/close-line'
import { withBlobImageParams } from '~/components/photos/helpers'

const props = withDefaults(defineProps<{
  media: NoteMediaItem[]
  eager?: boolean
}>(), {
  eager: false,
})

const SINGLE_IMAGE_MAX_HEIGHT_PX = 448

const images = computed(() => props.media.filter(item => item.kind === 'image'))
const videos = computed(() => props.media.filter(item => item.kind === 'video'))
const audios = computed(() => props.media.filter(item => item.kind === 'audio'))
const files = computed(() => props.media.filter(item => item.kind === 'file'))

const lightboxIndex = ref<number | null>(null)
const loadedCids = ref<Record<string, boolean>>({})

function markLoaded(cid: string) {
  loadedCids.value[cid] = true
}

function getSingleImageBoxStyle(item: NoteMediaItem): CSSProperties | undefined {
  if (!item.width || !item.height || item.width <= 0 || item.height <= 0)
    return undefined
  const cappedWidth = Math.min(item.width, Math.round(SINGLE_IMAGE_MAX_HEIGHT_PX * (item.width / item.height)))
  return {
    aspectRatio: `${item.width} / ${item.height}`,
    width: `min(100%, ${cappedWidth}px)`,
  }
}

const activeLightbox = computed(() =>
  lightboxIndex.value !== null ? images.value[lightboxIndex.value] ?? null : null,
)

function openLightbox(idx: number) {
  lightboxIndex.value = idx
}

function closeLightbox() {
  lightboxIndex.value = null
}

function stepLightbox(delta: number) {
  if (lightboxIndex.value === null || images.value.length <= 1)
    return
  lightboxIndex.value = (lightboxIndex.value + delta + images.value.length) % images.value.length
}

function videoPosterUrl(url?: string): string | undefined {
  if (!url)
    return undefined
  return withBlobImageParams(url, { width: 800, format: 'webp' })
}

function imagePlaceholderStyle(item: NoteMediaItem) {
  if (!item.placeholder)
    return undefined
  return {
    backgroundImage: `url("${item.placeholder.replace(/"/g, '%22')}")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
  }
}

onMounted(() => {
  const onKeydown = (event: KeyboardEvent) => {
    if (lightboxIndex.value === null)
      return
    if (event.key === 'Escape')
      closeLightbox()
    else if (event.key === 'ArrowRight')
      stepLightbox(1)
    else if (event.key === 'ArrowLeft')
      stepLightbox(-1)
  }
  window.addEventListener('keydown', onKeydown)
  onUnmounted(() => window.removeEventListener('keydown', onKeydown))
})
</script>

<template>
  <div class="space-y-2.5">
    <!-- Images Grid -->
    <div
      v-if="images.length === 1"
      class="photos relative isolate block max-w-full overflow-hidden rounded-sm bg-zinc-500/[0.06] align-top cursor-zoom-in"
      :style="getSingleImageBoxStyle(images[0]!)"
      @click.stop.prevent="openLightbox(0)"
    >
      <div
        v-if="images[0]!.placeholder"
        aria-hidden="true"
        class="absolute inset-0 z-0 pointer-events-none transition-opacity duration-200"
        :class="loadedCids[images[0]!.cid] ? 'opacity-0' : 'opacity-100'"
        :style="imagePlaceholderStyle(images[0]!)"
      />
      <AdaptivePhoto
        :src="images[0]!.url"
        :blob-width="1200"
        :lossless="false"
        :alt="images[0]!.alt || 'Note image'"
        :width="images[0]!.width"
        :height="images[0]!.height"
        :loading="eager ? 'eager' : 'lazy'"
        :decoding="eager ? 'sync' : 'async'"
        :img-class="getSingleImageBoxStyle(images[0]!)
          ? 'relative z-1 block w-full! h-full! object-cover m-0!'
          : 'relative z-1 block w-auto! h-auto! max-w-full max-h-112 m-0!'"
        @load="markLoaded(images[0]!.cid)"
        @error="markLoaded(images[0]!.cid)"
      />
    </div>

    <div
      v-else-if="images.length > 1"
      class="grid gap-1.5"
      :class="images.length === 2 || images.length === 4 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'"
    >
      <button
        v-for="(img, idx) in images"
        :key="img.cid"
        type="button"
        class="photos group relative isolate overflow-hidden rounded-sm bg-zinc-500/[0.06] aspect-square p-0 border-0 cursor-zoom-in"
        @click.stop.prevent="openLightbox(idx)"
      >
        <div
          v-if="img.placeholder"
          aria-hidden="true"
          class="absolute inset-0 z-0 pointer-events-none transition-opacity duration-200"
          :class="loadedCids[img.cid] ? 'opacity-0' : 'opacity-100'"
          :style="imagePlaceholderStyle(img)"
        />
        <AdaptivePhoto
          :src="img.url"
          :blob-width="images.length <= 2 ? 1200 : 800"
          :lossless="false"
          :alt="img.alt || `Image ${idx + 1}`"
          :width="img.width"
          :height="img.height"
          :loading="eager ? 'eager' : 'lazy'"
          :decoding="eager ? 'sync' : 'async'"
          img-class="relative z-1 block w-full h-full object-cover m-0!"
          @load="markLoaded(img.cid)"
          @error="markLoaded(img.cid)"
        />
      </button>
    </div>

    <!-- Video Players -->
    <div v-for="vid in videos" :key="vid.cid" class="overflow-hidden rounded-sm bg-black">
      <video
        controls
        playsinline
        preload="metadata"
        :poster="videoPosterUrl(vid.thumbUrl)"
        :src="vid.url"
        class="block w-full max-h-112 m-0!"
      />
    </div>

    <!-- Audio Players -->
    <div v-for="aud in audios" :key="aud.cid" class="pt-1">
      <div v-if="aud.fileName" class="text-xs op55 mb-1 truncate">
        {{ aud.fileName }}
      </div>
      <audio
        controls
        preload="metadata"
        :src="aud.url"
        class="w-full h-9"
      />
    </div>

    <!-- File Downloads -->
    <div v-if="files.length" class="flex flex-wrap gap-2 pt-0.5">
      <a
        v-for="file in files"
        :key="file.cid"
        :href="file.url"
        target="_blank"
        rel="noopener noreferrer"
        class="note-file-pill inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm border border-zinc-200/80 dark:border-zinc-800/80 hover:border-zinc-400 dark:hover:border-zinc-600 text-xs text-[var(--fg)] no-underline! transition-colors"
      >
        <IconAttachment class="inline-block w-[1.1em] h-[1.1em] op65" aria-hidden="true" />
        <span>{{ file.fileName || 'attachment' }}</span>
      </a>
    </div>

    <!-- Lightbox Modal -->
    <Teleport to="body">
      <div
        v-if="activeLightbox"
        role="dialog"
        aria-modal="true"
        class="fixed inset-0 z-120 bg-black/90 flex items-center justify-center p-4 sm:p-8"
        @click.self="closeLightbox"
      >
        <button
          type="button"
          aria-label="Close lightbox"
          class="fixed top-4 right-4 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center border-0 cursor-pointer"
          @click="closeLightbox"
        >
          <IconClose class="w-5 h-5" aria-hidden="true" />
        </button>

        <button
          v-if="images.length > 1"
          type="button"
          aria-label="Previous image"
          class="fixed left-3 sm:left-6 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center border-0 cursor-pointer"
          @click="stepLightbox(-1)"
        >
          <IconPrev class="w-5 h-5" aria-hidden="true" />
        </button>

        <AdaptivePhoto
          :src="activeLightbox.originalUrl || activeLightbox.url"
          :blob-width="2400"
          :lossless="false"
          :alt="activeLightbox.alt || 'Image preview'"
          :width="activeLightbox.width"
          :height="activeLightbox.height"
          decoding="async"
          img-class="max-w-full max-h-[88vh] w-auto! h-auto! object-contain rounded-sm"
        />

        <button
          v-if="images.length > 1"
          type="button"
          aria-label="Next image"
          class="fixed right-3 sm:right-6 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center border-0 cursor-pointer"
          @click="stepLightbox(1)"
        >
          <IconNext class="w-5 h-5" aria-hidden="true" />
        </button>
      </div>
    </Teleport>
  </div>
</template>
