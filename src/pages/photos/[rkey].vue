<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { PhotoItem, SiteRuntimeConfig } from '#shared/atproto'
import type { LossyAdaptiveImageFormat } from '~/components/photos/helpers'
import type { RectLike } from '~/logics/lightbox-flip'
import IconArrowLeft from '~icons/ri/arrow-left-s-line'
import IconArrowRight from '~icons/ri/arrow-right-s-line'
import IconBluesky from '~icons/ri/bluesky-line'
import IconHashtag from '~icons/ri/hashtag'
import { bskyPostWebUrl, buildPhotoTargetKey, DEFAULT_BSKY_HANDLE, DEFAULT_SITE_ORIGIN, getPhotoPath } from '#shared/atproto'
import {
  extractBlobFormatFromUrl,
  getPhotoPlaceholderStyle,
  getPreferredPhotoUrl,
  hasPhotoSourceLoaded,
  isAdaptiveImagePath,
  prewarmPhotoUrl,
  resolveLossyImageFormat,
  shouldSkipPhotoPreload,
  withBlobImageParams,
} from '~/components/photos/helpers'
import { findCachedPhoto, getPayloadCachedData } from '~/logics/cache'
import { useImageFormatSupport } from '~/logics/image-support'
import { isValidRectInViewport, prefersReducedMotion } from '~/logics/lightbox-flip'
import {
  beginExclusiveTransition,
  hintNextNavigationDirection,
  skipNextViewTransitionOnce,
  useNavTransitionActive,
  useViewTransitionTarget,
} from '~/logics/view-transition'

const route = useRoute()
const router = useRouter()
const rkey = computed(() => String(route.params.rkey || ''))
const { heroStyle, isPhotoTarget, photoHeroStyle } = useViewTransitionTarget()

const { data: configData } = useFetch<SiteRuntimeConfig>('/api/config', {
  key: 'site-runtime-config',
  getCachedData: getPayloadCachedData,
})

const { data: photo, status, error, refresh } = await useFetch<PhotoItem>(
  () => `/api/photos/${encodeURIComponent(rkey.value)}`,
  {
    key: () => `photo:${rkey.value}`,
    lazy: true,
    getCachedData: (key, nuxtApp, ctx) => findCachedPhoto(rkey.value, key, nuxtApp, ctx),
    watch: [rkey],
  },
)

const { data: galleryData } = useFetch<{ items: PhotoItem[] }>('/api/photos', {
  key: 'photos-gallery',
  lazy: true,
  server: false,
  getCachedData: getPayloadCachedData,
  query: { limit: 200 },
})

if (error.value && import.meta.server) {
  setResponseStatus(error.value.statusCode || 404)
}

const activePhoto = computed<PhotoItem | null>(() => {
  const current = photo.value
  if (!current)
    return null
  const param = rkey.value.toLowerCase()
  return current.rkey.toLowerCase() === param || current.slug?.toLowerCase() === param
    ? current
    : null
})

const isLoading = computed(() =>
  !activePhoto.value && !error.value && (status.value === 'pending' || status.value === 'idle' || Boolean(photo.value)),
)
const imageLoaded = ref(false)
const heroFailed = ref(false)
const previewLoaded = ref(false)
const previewFailed = ref(false)
const placeholderSettled = ref(false)
let placeholderSettleTimer: ReturnType<typeof setTimeout> | null = null
const clientSwitched = ref(false)
const heroFrameRef = ref<HTMLElement>()
const heroPreviewRef = ref<{ imgRef?: HTMLImageElement }>()
const heroPhotoRef = ref<{ imgRef?: HTMLImageElement }>()
const viewerRef = ref<{
  isZoomed?: boolean
  playOpenFlip?: (sourceRect?: RectLike | null) => Promise<void>
  playCloseFlip?: (sourceRect?: RectLike | null) => Promise<void>
  cancelFlipAnimation?: () => void
}>()
const preferredLossyFormat = useState<LossyAdaptiveImageFormat | undefined>('adaptive-photo-lossy-format', () => undefined)
const { supportsAvif, supportsWebp } = useImageFormatSupport()
const isNavTransitionActive = useNavTransitionActive()

const viewerOpen = ref(false)
const viewerRkey = ref<string | null>(null)
const viewerVtState = ref<'idle' | 'opening' | 'closing'>('idle')
const heroHiddenForViewer = shallowRef(false)
let viewerVtSeq = 0
let releaseViewerScope: (() => void) | null = null

const targetKey = computed(() => activePhoto.value ? buildPhotoTargetKey(activePhoto.value.rkey) : '')
const siteOrigin = computed(() => configData.value?.siteOrigin || DEFAULT_SITE_ORIGIN)
const bskyHandle = computed(() => configData.value?.bskyHandle || DEFAULT_BSKY_HANDLE)
const bskyUrl = computed(() => bskyPostWebUrl(activePhoto.value?.bskyPostUri, bskyHandle.value))
const placeholderStyle = computed(() => activePhoto.value ? getPhotoPlaceholderStyle(activePhoto.value) : {})
const heroSrc = computed(() => activePhoto.value?.url || activePhoto.value?.originalUrl)
const hasHeroDimensions = computed(() =>
  Boolean(activePhoto.value?.width && activePhoto.value?.height && activePhoto.value.width > 0 && activePhoto.value.height > 0),
)
const hasHeroPreviewLayer = computed(() =>
  Boolean(hasHeroDimensions.value && heroSrc.value && isAdaptiveImagePath(heroSrc.value)),
)
const shouldRenderHeroUpgrade = computed(() =>
  !hasHeroPreviewLayer.value || !isNavTransitionActive.value,
)
const frameStyle = computed<CSSProperties>(() => {
  const current = activePhoto.value
  if (!current?.width || !current?.height || current.width <= 0 || current.height <= 0)
    return {}
  const ratio = current.width / current.height
  return {
    aspectRatio: `${current.width} / ${current.height}`,
    width: `min(100%, 56rem, calc((100svh - 14rem) * ${ratio.toFixed(6)}))`,
  }
})
const heroFrameTransitionStyle = computed<CSSProperties | undefined>(() => {
  if (activePhoto.value)
    return photoHeroStyle('photo', activePhoto.value, 'vt-photo')
  return heroStyle(`photo:${rkey.value}`, 'vt-photo')
})
const isHeroRouteTarget = computed(() =>
  Boolean(activePhoto.value && isPhotoTarget('photo', activePhoto.value)),
)

const hasTitleHeader = computed(() => Boolean(activePhoto.value?.caption || bskyUrl.value))
const showTitle = shallowRef(false)
const showDetails = shallowRef(false)

function updateRevealThresholds() {
  if (!import.meta.client)
    return
  const y = window.scrollY
  const nextTitle = y >= 40
  const nextDetails = y >= (hasTitleHeader.value ? 160 : 40)
  if (showTitle.value !== nextTitle)
    showTitle.value = nextTitle
  if (showDetails.value !== nextDetails)
    showDetails.value = nextDetails
}

const viewerPhotos = computed<PhotoItem[]>(() => {
  const current = activePhoto.value
  if (!current)
    return []
  const items = galleryData.value?.items
  if (items?.length && items.some(item => item.rkey === current.rkey))
    return items
  return [current]
})

const currentGalleryIndex = computed(() => {
  const current = activePhoto.value
  if (!current)
    return -1
  return viewerPhotos.value.findIndex(item => item.rkey === current.rkey)
})

const viewerIndex = computed(() => {
  const target = viewerRkey.value ?? activePhoto.value?.rkey ?? rkey.value
  const idx = viewerPhotos.value.findIndex(item => item.rkey === target)
  return idx >= 0 ? idx : 0
})

const prevPhoto = computed(() => {
  const idx = currentGalleryIndex.value
  return idx > 0 ? viewerPhotos.value[idx - 1] : undefined
})

const nextPhoto = computed(() => {
  const idx = currentGalleryIndex.value
  return idx >= 0 && idx < viewerPhotos.value.length - 1 ? viewerPhotos.value[idx + 1] : undefined
})

function getHeroRectIfVisible(): RectLike | null {
  const el = heroFrameRef.value
  if (!el || !el.isConnected)
    return null
  const rect = el.getBoundingClientRect()
  return isValidRectInViewport(rect) ? rect : null
}

function cleanupViewerTransition(seq?: number) {
  if (seq !== undefined && seq !== viewerVtSeq)
    return
  viewerVtState.value = 'idle'
  const release = releaseViewerScope
  releaseViewerScope = null
  release?.()
  if (import.meta.client) {
    const root = document.documentElement
    root.classList.remove('vt-viewer')
    delete root.dataset.vtViewer
  }
}

async function interruptViewerTransition() {
  viewerVtSeq += 1
  viewerRef.value?.cancelFlipAnimation?.()
  cleanupViewerTransition()
}

async function openViewer() {
  if (viewerVtState.value === 'opening')
    return
  if (viewerVtState.value === 'closing')
    await interruptViewerTransition()
  if (!activePhoto.value || viewerOpen.value)
    return
  if (!import.meta.client || prefersReducedMotion()) {
    viewerRkey.value = activePhoto.value.rkey
    viewerOpen.value = true
    return
  }

  const seq = ++viewerVtSeq
  const sourceRect = getHeroRectIfVisible()
  releaseViewerScope = beginExclusiveTransition('viewer', () => {
    void interruptViewerTransition()
  })
  viewerRkey.value = activePhoto.value.rkey
  viewerVtState.value = 'opening'
  heroHiddenForViewer.value = Boolean(sourceRect)
  const root = document.documentElement
  root.classList.add('vt-viewer')
  root.dataset.vtViewer = 'open'
  viewerOpen.value = true
  await nextTick()
  if (seq !== viewerVtSeq)
    return

  try {
    await viewerRef.value?.playOpenFlip?.(sourceRect)
  }
  finally {
    cleanupViewerTransition(seq)
  }
}

function handleViewerIndexChange(nextIndex: number) {
  const selected = viewerPhotos.value[nextIndex]
  if (selected)
    viewerRkey.value = selected.rkey
}

async function handleViewerClose() {
  if (viewerVtState.value === 'closing')
    return
  if (viewerVtState.value === 'opening')
    await interruptViewerTransition()
  if (!viewerOpen.value)
    return

  const selectedRkey = viewerRkey.value
  const currentRkey = activePhoto.value?.rkey ?? rkey.value
  const targetSwitched = Boolean(selectedRkey && selectedRkey !== currentRkey)
  const selectedPhoto = targetSwitched ? viewerPhotos.value.find(item => item.rkey === selectedRkey) : undefined
  const targetPath = selectedPhoto ? getPhotoPath(selectedPhoto) : `/photos/${encodeURIComponent(selectedRkey || '')}`

  if (!import.meta.client || prefersReducedMotion()) {
    heroHiddenForViewer.value = false
    viewerRkey.value = null
    viewerOpen.value = false
    if (targetSwitched && selectedRkey) {
      skipNextViewTransitionOnce()
      void router.replace(targetPath).catch(() => {})
    }
    return
  }

  const seq = ++viewerVtSeq
  releaseViewerScope = beginExclusiveTransition('viewer', () => {
    void interruptViewerTransition()
  })
  viewerVtState.value = 'closing'
  const root = document.documentElement
  root.classList.add('vt-viewer')
  root.dataset.vtViewer = 'close'

  if (targetSwitched && selectedRkey) {
    skipNextViewTransitionOnce()
    await router.replace(targetPath).catch(() => {})
    window.scrollTo(0, 0)
    await nextTick()
  }

  if (seq !== viewerVtSeq)
    return

  const sourceRect = viewerRef.value?.isZoomed ? null : getHeroRectIfVisible()
  heroHiddenForViewer.value = Boolean(sourceRect)

  try {
    await viewerRef.value?.playCloseFlip?.(sourceRect)
  }
  finally {
    heroHiddenForViewer.value = false
    if (seq === viewerVtSeq) {
      viewerOpen.value = false
      viewerRkey.value = null
    }
    cleanupViewerTransition(seq)
  }
}

useHead(() => ({
  title: activePhoto.value?.caption
    ? `${activePhoto.value.caption} - Photos - Nokiy`
    : (activePhoto.value || isLoading.value ? 'Photo - Nokiy' : '404 - Photo not found'),
  link: activePhoto.value
    ? [{ rel: 'canonical', href: `${siteOrigin.value}${getPhotoPath(activePhoto.value)}` }]
    : [],
}))

useSeoMeta({
  description: () => activePhoto.value?.caption,
  ogTitle: () => activePhoto.value?.caption || 'Photo - Nokiy',
  ogImage: () => activePhoto.value?.url
    ? `${siteOrigin.value}${withBlobImageParams(activePhoto.value.url, { width: 1200, format: 'jpeg' })}`
    : undefined,
  ogUrl: () => `${siteOrigin.value}${route.path}`,
})

function resetPlaceholderSettle() {
  if (placeholderSettleTimer) {
    clearTimeout(placeholderSettleTimer)
    placeholderSettleTimer = null
  }
  placeholderSettled.value = false
}

function schedulePlaceholderSettle() {
  if (placeholderSettled.value || placeholderSettleTimer)
    return
  if (!import.meta.client) {
    placeholderSettled.value = true
    return
  }
  placeholderSettleTimer = setTimeout(() => {
    placeholderSettleTimer = null
    placeholderSettled.value = true
  }, 320)
}

function handleHeroLoad() {
  imageLoaded.value = true
  heroFailed.value = false
  schedulePlaceholderSettle()
}

function handleHeroError() {
  heroFailed.value = true
  if (!previewLoaded.value)
    imageLoaded.value = true
  schedulePlaceholderSettle()
}

function handlePreviewLoad() {
  previewLoaded.value = true
  previewFailed.value = false
  schedulePlaceholderSettle()
}

function handlePreviewError() {
  previewFailed.value = true
}

function syncHeroImagesLoaded() {
  const heroImg = heroPhotoRef.value?.imgRef
  const previewImg = heroPreviewRef.value?.imgRef
  imageLoaded.value = Boolean(heroImg?.complete && heroImg.naturalWidth > 0)
  previewLoaded.value = Boolean(previewImg?.complete && previewImg.naturalWidth > 0)
  if (imageLoaded.value)
    heroFailed.value = false
  if (previewLoaded.value)
    previewFailed.value = false
  if (imageLoaded.value || previewLoaded.value) {
    if (placeholderSettleTimer) {
      clearTimeout(placeholderSettleTimer)
      placeholderSettleTimer = null
    }
    placeholderSettled.value = true
  }
}

function resolveCurrentLossyFormat(): LossyAdaptiveImageFormat | undefined {
  const fromSupport = resolveLossyImageFormat({
    avif: supportsAvif.value,
    webp: supportsWebp.value,
  })
  if (fromSupport)
    return fromSupport
  const fromHero = extractBlobFormatFromUrl(heroPhotoRef.value?.imgRef?.currentSrc)
  if (fromHero && fromHero !== 'jxl')
    return fromHero
  const fromPreview = extractBlobFormatFromUrl(heroPreviewRef.value?.imgRef?.currentSrc)
  if (fromPreview && fromPreview !== 'jxl')
    return fromPreview
  return preferredLossyFormat.value
}

function preloadAdjacentHeroImages() {
  if (!import.meta.client || isNavTransitionActive.value || shouldSkipPhotoPreload())
    return
  const format = resolveCurrentLossyFormat()
  if (!format)
    return
  for (const candidate of [prevPhoto.value, nextPhoto.value]) {
    const rawSrc = candidate?.url || candidate?.originalUrl
    if (!rawSrc || !isAdaptiveImagePath(rawSrc))
      continue
    prewarmPhotoUrl(getPreferredPhotoUrl(rawSrc, { width: 1200, format }))
  }
}

onMounted(() => {
  if (!isNavTransitionActive.value)
    updateRevealThresholds()
  window.addEventListener('scroll', updateRevealThresholds, { passive: true })
  syncHeroImagesLoaded()
  preloadAdjacentHeroImages()
})

watch(hasTitleHeader, () => {
  if (!isNavTransitionActive.value)
    updateRevealThresholds()
})

watch(rkey, () => {
  clientSwitched.value = true
  imageLoaded.value = false
  heroFailed.value = false
  previewLoaded.value = false
  previewFailed.value = false
  resetPlaceholderSettle()
  if (viewerVtState.value === 'idle') {
    viewerOpen.value = false
    viewerRkey.value = null
  }
})

watch(() => activePhoto.value?.rkey, () => {
  imageLoaded.value = false
  heroFailed.value = false
  previewLoaded.value = false
  previewFailed.value = false
  resetPlaceholderSettle()
})

watch([rkey, () => activePhoto.value?.rkey], () => {
  syncHeroImagesLoaded()
}, { flush: 'post' })

watch([prevPhoto, nextPhoto, supportsAvif, supportsWebp, preferredLossyFormat, isNavTransitionActive], () => {
  preloadAdjacentHeroImages()
})

watch(isNavTransitionActive, (active) => {
  if (!active) {
    updateRevealThresholds()
    void nextTick(() => syncHeroImagesLoaded())
  }
})

onUnmounted(() => {
  heroHiddenForViewer.value = false
  window.removeEventListener('scroll', updateRevealThresholds)
  resetPlaceholderSettle()
  cleanupViewerTransition()
})
</script>

<template>
  <article class="w-full">
    <div v-if="isLoading" class="prose m-auto py-2">
      <PageLoading variant="photo" label="Loading photo" />
      <div data-markdown-ignore class="mt-8 print:hidden">
        <BackLink to="/photos" label="Back to photos" />
      </div>
    </div>

    <div v-else-if="!activePhoto && error && error.statusCode && error.statusCode >= 500" role="alert" class="prose m-auto py-12">
      <h1>Failed to load</h1>
      <p class="text-red-600 dark:text-red-400">
        {{ error.statusMessage || error.message }}
      </p>
      <div class="flex items-center gap-4">
        <button
          type="button"
          class="px-3 py-1.5 text-sm rounded border border-zinc-300 dark:border-zinc-700 bg-transparent cursor-pointer text-inherit hover:border-zinc-500 transition"
          @click="refresh()"
        >
          Retry
        </button>
        <BackLink to="/photos" label="Back to photos" />
      </div>
    </div>

    <div v-else-if="!activePhoto" class="prose m-auto py-12">
      <h1>404</h1>
      <p class="op60">
        Photo not found.
      </p>
      <BackLink to="/photos" label="Back to photos" />
    </div>

    <div v-else>
      <section
        class="min-h-[calc(100svh-8rem)] flex flex-col items-center justify-center"
        :class="hasTitleHeader ? 'pb-4' : 'pb-10 sm:pb-14'"
      >
        <div class="w-full flex flex-col items-center">
          <div
            ref="heroFrameRef"
            :key="`frame:${activePhoto.rkey}`"
            class="photos relative isolate overflow-hidden rounded-sm mx-auto max-w-[min(100%,56rem)] max-h-[calc(100svh-14rem)] bg-zinc-500/[0.06] flex items-center justify-center cursor-zoom-in"
            :class="[
              hasHeroDimensions ? '' : 'w-fit',
              heroHiddenForViewer ? 'invisible' : '',
            ]"
            :data-vt-hero="isHeroRouteTarget ? 'vt-photo' : undefined"
            :style="[frameStyle, heroFrameTransitionStyle]"
            @click="openViewer"
          >
            <div
              v-if="activePhoto.placeholder && !placeholderSettled && !hasPhotoSourceLoaded(heroSrc, 800) && !hasPhotoSourceLoaded(heroSrc, 1200)"
              :key="`placeholder:${activePhoto.rkey}`"
              aria-hidden="true"
              class="absolute z-0 pointer-events-none transition-opacity duration-300"
              :class="previewLoaded || imageLoaded || heroFailed ? 'opacity-0' : 'opacity-100'"
              :style="placeholderStyle"
            />
            <AdaptivePhoto
              v-if="hasHeroPreviewLayer"
              :key="`preview:${activePhoto.rkey}`"
              ref="heroPreviewRef"
              :src="heroSrc"
              :blob-width="800"
              :lossless="false"
              alt=""
              :aria-hidden="true"
              :width="activePhoto.width"
              :height="activePhoto.height"
              loading="eager"
              decoding="async"
              data-photo-layer="preview"
              :img-class="[
                'no-preview absolute inset-0 z-1 block w-full h-full object-contain m-0! pointer-events-none transition-opacity duration-200',
                previewFailed
                  ? 'opacity-0'
                  : (imageLoaded && !heroFailed ? 'opacity-0 delay-200' : 'opacity-100'),
              ].join(' ')"
              @load="handlePreviewLoad"
              @error="handlePreviewError"
            />
            <AdaptivePhoto
              v-if="shouldRenderHeroUpgrade"
              :key="activePhoto.rkey"
              ref="heroPhotoRef"
              :src="heroSrc"
              :blob-width="1200"
              :lossless="false"
              :alt="activePhoto.caption || activePhoto.rkey"
              :width="activePhoto.width"
              :height="activePhoto.height"
              loading="eager"
              decoding="async"
              fetchpriority="high"
              data-photo-layer="hero"
              :img-class="[
                hasHeroDimensions
                  ? 'no-preview relative z-2 block w-full h-full object-contain m-0! transition-opacity duration-200'
                  : 'no-preview relative z-2 block w-auto h-auto max-w-full max-h-[calc(100svh-14rem)] object-contain m-0! transition-opacity duration-200',
                (heroFailed && previewLoaded) || (!imageLoaded && (previewLoaded || clientSwitched)) ? 'opacity-0' : 'opacity-100',
              ].join(' ')"
              @load="handleHeroLoad"
              @error="handleHeroError"
            />
          </div>

          <div
            v-if="hasTitleHeader"
            data-markdown-ignore
            data-photo-stage="title"
            class="prose w-full mt-5 sm:mt-6 flex flex-col items-center gap-2 text-center photo-reveal"
            :class="showTitle ? 'is-revealed' : ''"
          >
            <h1
              v-if="activePhoto.caption"
              class="m-0! text-center text-base! sm:text-lg! font-sans! font-normal! leading-snug! text-[var(--fg-deep)]!"
            >
              {{ activePhoto.caption }}
            </h1>

            <a
              v-if="bskyUrl"
              :href="bskyUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1 text-sm text-[var(--fg)] op60 no-underline! border-b-0! hover:op100 hover:text-[var(--fg-deeper)] transition-colors"
            >
              <IconBluesky class="w-[1.05em] h-[1.05em] shrink-0" aria-hidden="true" />
              <span>Bluesky</span>
            </a>
          </div>
        </div>
      </section>

      <div class="prose m-auto">
        <div
          data-photo-stage="details"
          class="pt-8 photo-reveal"
          :class="showDetails ? 'is-revealed' : ''"
        >
          <div class="photo-reveal-item" style="--reveal-delay: 0ms">
            <PhotoExifPanel :photo="activePhoto" :active="showDetails && !isNavTransitionActive" class="mb-5" />
          </div>

          <div
            v-if="activePhoto.tags.length"
            class="photo-reveal-item flex flex-wrap items-center gap-x-3 gap-y-1 mb-6 text-sm"
            style="--reveal-delay: 45ms"
          >
            <NuxtLink
              v-for="tag in activePhoto.tags"
              :key="tag"
              :to="`/photos?tag=${encodeURIComponent(tag)}`"
              class="inline-flex items-center gap-0.5 text-[var(--fg)] op50 hover:op100 no-underline! border-b-0! transition-opacity"
            >
              <IconHashtag class="inline-block w-[1em] h-[1em] shrink-0" aria-hidden="true" />
              <span>{{ tag }}</span>
            </NuxtLink>
          </div>

          <div
            v-if="prevPhoto || nextPhoto"
            data-markdown-ignore
            class="photo-reveal-item mt-5 flex items-center justify-between gap-4 text-sm print:hidden"
            style="--reveal-delay: 80ms"
          >
            <NuxtLink
              v-if="prevPhoto"
              :to="getPhotoPath(prevPhoto)"
              class="group inline-flex items-center gap-1 text-[var(--fg)] op55 hover:op100 no-underline! border-b-0! transition-opacity"
              @click="hintNextNavigationDirection('tab-left')"
            >
              <IconArrowLeft class="w-4 h-4 shrink-0 transition-transform duration-200 group-hover:-translate-x-0.5" aria-hidden="true" />
              <span>Previous</span>
            </NuxtLink>
            <span v-else />

            <NuxtLink
              v-if="nextPhoto"
              :to="getPhotoPath(nextPhoto)"
              class="group inline-flex items-center gap-1 text-[var(--fg)] op55 hover:op100 no-underline! border-b-0! transition-opacity ml-auto"
              @click="hintNextNavigationDirection('tab-right')"
            >
              <span>Next</span>
              <IconArrowRight class="w-4 h-4 shrink-0 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
            </NuxtLink>
          </div>

          <div class="photo-reveal-item" style="--reveal-delay: 115ms">
            <CommentSection
              v-if="targetKey && !isNavTransitionActive"
              :target-key="targetKey"
              :bsky-post-uri="activePhoto.bskyPostUri"
              :bsky-post-cid="activePhoto.bskyPostCid"
              :expected-count="activePhoto.commentCount"
            />
          </div>

          <div data-markdown-ignore class="photo-reveal-item mt-8 flex items-center justify-between gap-4 print:hidden" style="--reveal-delay: 145ms">
            <BackLink to="/photos" label="Back to photos" />
            <ShareButton :title="activePhoto.caption || 'Photo - Nokiy'" :text="activePhoto.caption" />
          </div>
        </div>
      </div>

      <PhotoViewer
        ref="viewerRef"
        :open="viewerOpen"
        :photos="viewerPhotos"
        :current-index="viewerIndex"
        :transitioning="viewerVtState !== 'idle'"
        @close="handleViewerClose"
        @index-change="handleViewerIndexChange"
      />
    </div>
  </article>
</template>

<style scoped>
.photo-reveal {
  opacity: 0;
  transform: translate3d(0, 14px, 0);
  pointer-events: none;
  transition:
    opacity 0.34s var(--ease-out-expo),
    transform 0.42s var(--ease-spring);
}

.photo-reveal.is-revealed,
.photo-reveal:focus-within {
  opacity: 1;
  transform: translate3d(0, 0, 0);
  pointer-events: auto;
}

.photo-reveal .photo-reveal-item {
  opacity: 0;
  transform: translate3d(0, 10px, 0);
  transition:
    opacity 0.32s var(--ease-out-expo) var(--reveal-delay, 0ms),
    transform 0.4s var(--ease-spring) var(--reveal-delay, 0ms);
}

.photo-reveal.is-revealed .photo-reveal-item,
.photo-reveal:focus-within .photo-reveal-item {
  opacity: 1;
  transform: translate3d(0, 0, 0);
}

@media (prefers-reduced-motion: reduce), print {
  .photo-reveal,
  .photo-reveal .photo-reveal-item {
    opacity: 1;
    transform: none;
    pointer-events: auto;
    transition: none;
  }
}
</style>
