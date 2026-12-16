<script setup lang="ts">
import type { Component } from 'vue'
import type { PhotoItem } from '#shared/atproto'
import IconDimensions from '~icons/ri/aspect-ratio-line'
import IconCalendar from '~icons/ri/calendar-line'
import IconCamera from '~icons/ri/camera-3-line'
import IconAperture from '~icons/ri/camera-lens-line'
import IconIso from '~icons/ri/contrast-2-line'
import IconLens from '~icons/ri/focus-2-line'
import IconFocal from '~icons/ri/focus-3-line'
import IconPixels from '~icons/ri/grid-line'
import IconMapPin from '~icons/ri/map-pin-line'
import IconShutter from '~icons/ri/timer-line'
import {
  formatPhotoAperture,
  formatPhotoDimensions,
  formatPhotoFullDate,
  formatPhotoMegapixels,
  formatPhotoShutter,
  getPhotoThumbnailUrl,
} from './helpers'

interface ExposureEntry {
  key: string
  label: string
  value: string
  icon: Component
}

const props = withDefaults(defineProps<{
  photo: PhotoItem
  active?: boolean
}>(), {
  active: true,
})

const exposureItems = computed<ExposureEntry[]>(() => {
  const list: ExposureEntry[] = []
  if (props.photo.exif.focalLength) {
    list.push({
      key: 'focal',
      label: 'Focal length',
      value: String(props.photo.exif.focalLength),
      icon: IconFocal,
    })
  }
  const aperture = formatPhotoAperture(props.photo.exif.aperture != null ? String(props.photo.exif.aperture) : undefined)
  if (aperture) {
    list.push({
      key: 'aperture',
      label: 'Aperture',
      value: aperture,
      icon: IconAperture,
    })
  }
  const shutter = formatPhotoShutter(props.photo.exif.shutter != null ? String(props.photo.exif.shutter) : undefined)
  if (shutter) {
    list.push({
      key: 'shutter',
      label: 'Shutter',
      value: shutter,
      icon: IconShutter,
    })
  }
  if (props.photo.exif.iso != null) {
    list.push({
      key: 'iso',
      label: 'ISO',
      value: `ISO ${props.photo.exif.iso}`,
      icon: IconIso,
    })
  }
  return list
})

const displayDate = computed(() => formatPhotoFullDate(props.photo))
const dimensions = computed(() => formatPhotoDimensions(props.photo.width, props.photo.height))
const megapixels = computed(() => formatPhotoMegapixels(props.photo.width, props.photo.height))
const thumbnailUrl = computed(() => getPhotoThumbnailUrl(props.photo))

const hasMetadata = computed(() =>
  Boolean(
    props.photo.camera
    || props.photo.lens
    || exposureItems.value.length
    || displayDate.value
    || props.photo.location
    || dimensions.value
    || megapixels.value,
  ),
)
const hasContent = computed(() => hasMetadata.value || Boolean(thumbnailUrl.value))
</script>

<template>
  <div
    v-if="hasContent"
    data-markdown-ignore
    class="py-1"
  >
    <div
      class="grid grid-cols-1 gap-4 items-center"
      :class="hasMetadata && thumbnailUrl ? 'sm:grid-cols-[minmax(0,1fr)_13rem]' : ''"
    >
      <div v-if="hasMetadata" class="min-w-0 space-y-1.5">
        <div
          v-if="photo.camera || photo.lens"
          class="flex flex-wrap items-baseline gap-x-3 gap-y-1"
        >
          <span
            v-if="photo.camera"
            class="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--fg-deep)]"
          >
            <IconCamera class="w-[1.05em] h-[1.05em] op55 shrink-0 self-center" aria-hidden="true" />
            <span>{{ photo.camera }}</span>
          </span>
          <span
            v-if="photo.lens"
            class="inline-flex items-center gap-1.5 text-xs text-[var(--fg)] op65"
          >
            <IconLens class="w-[1.05em] h-[1.05em] op60 shrink-0 self-center" aria-hidden="true" />
            <span>{{ photo.lens }}</span>
          </span>
        </div>

        <div
          v-if="exposureItems.length"
          class="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-sm text-[var(--fg-deep)] op85 tabular-nums"
        >
          <span
            v-for="item in exposureItems"
            :key="item.key"
            class="inline-flex items-center gap-1.5"
            :title="item.label"
          >
            <component :is="item.icon" class="w-[1.05em] h-[1.05em] op55 shrink-0" aria-hidden="true" />
            <span>{{ item.value }}</span>
          </span>
        </div>

        <div
          v-if="displayDate || photo.location"
          class="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-[var(--fg)] op65 tabular-nums"
        >
          <span v-if="displayDate" class="inline-flex items-center gap-1.5">
            <IconCalendar class="w-[1.05em] h-[1.05em] shrink-0" aria-hidden="true" />
            <time :datetime="photo.takenAt || photo.createdAt">{{ displayDate }}</time>
          </span>
          <span v-if="photo.location" class="inline-flex items-center gap-1.5">
            <IconMapPin class="w-[1.05em] h-[1.05em] shrink-0" aria-hidden="true" />
            <span>{{ photo.location }}</span>
          </span>
        </div>

        <div
          v-if="dimensions || megapixels"
          class="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-[var(--fg)] op55 tabular-nums"
        >
          <span v-if="dimensions" class="inline-flex items-center gap-1.5">
            <IconDimensions class="w-[1.05em] h-[1.05em] shrink-0" aria-hidden="true" />
            <span>{{ dimensions }}</span>
          </span>
          <span v-if="megapixels" class="inline-flex items-center gap-1.5">
            <IconPixels class="w-[1.05em] h-[1.05em] shrink-0" aria-hidden="true" />
            <span>{{ megapixels }}</span>
          </span>
        </div>
      </div>

      <div v-if="thumbnailUrl" class="min-w-0">
        <ClientOnly>
          <PhotoHistogram :src="thumbnailUrl" :active="active" tone="auto" height-class="h-22" />
          <template #fallback>
            <div aria-hidden="true" class="h-22 w-full rounded-sm bg-zinc-500/8 dark:bg-zinc-400/8" />
          </template>
        </ClientOnly>
      </div>
    </div>
  </div>
</template>
