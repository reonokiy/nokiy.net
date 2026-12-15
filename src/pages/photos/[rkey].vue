<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { AdaptiveImageFormat, PhotoItem, SiteRuntimeConfig } from '#shared/atproto'
import IconArrowLeft from '~icons/ri/arrow-left-s-line'
import IconArrowRight from '~icons/ri/arrow-right-s-line'
import IconBluesky from '~icons/ri/bluesky-line'
import IconHashtag from '~icons/ri/hashtag'
import { bskyPostWebUrl, buildPhotoTargetKey, DEFAULT_BSKY_HANDLE, DEFAULT_SITE_ORIGIN, getPhotoPath } from '#shared/atproto'
import {
  extractBlobFormatFromUrl,
  getPhotoPlaceholderStyle,
  getPreferredPhotoUrl,
  withBlobImageParams,
} from '~/components/photos/helpers'
import { findCachedPhoto, getPayloadCachedData } from '~/logics/cache'
import { useImageFormatSupport } from '~/logics/image-support'
import {
  beginExclusiveTransition,
  canUseViewTransitions,
  hintNextNavigationDirection,
  skipNextViewTransitionOnce,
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
const clientSwitched = ref(false)
const heroFrameRef = ref<HTMLElement>()
const heroPhotoRef = ref<{ imgRef?: HTMLImageElement }>()
const viewerRef = ref<{ isZoomed?: boolean, waitForImageReady?: (timeoutMs?: number) => Promise<void> }>()
const preferredAdaptiveFormat = useState<AdaptiveImageFormat | undefined>('adaptive-photo-format', () => undefined)
const { preferredFormat } = useImageFormatSupport()

const viewerOpen = ref(false)
const viewerRkey = ref<string | null>(null)
const viewerVtState = ref<'idle' | 'opening' | 'closing'>('idle')
const viewerMorphPhoto = ref(false)
let viewerVtSeq = 0
let activeViewerTransition: ViewTransition | null = null
let releaseViewerScope: (() => void) | null = null

const targetKey = computed(() => activePhoto.value ? buildPhotoTargetKey(activePhoto.value.rkey) : '')
const siteOrigin = computed(() => configData.value?.siteOrigin || DEFAULT_SITE_ORIGIN)
const bskyHandle = computed(() => configData.value?.bskyHandle || DEFAULT_BSKY_HANDLE)
const bskyUrl = computed(() => bskyPostWebUrl(activePhoto.value?.bskyPostUri, bskyHandle.value))
const placeholderStyle = computed(() => activePhoto.value ? getPhotoPlaceholderStyle(activePhoto.value) : {})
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
  if (viewerVtState.value !== 'idle' && viewerMorphPhoto.value && !viewerOpen.value)
    return { viewTransitionName: 'vt-viewer-photo' }
  if (activePhoto.value)
    return photoHeroStyle('photo', activePhoto.value, 'vt-photo')
  return heroStyle(`photo:${rkey.value}`, 'vt-photo')
})
const isHeroRouteTarget = computed(() =>
  Boolean(activePhoto.value && isPhotoTarget('photo', activePhoto.value)),
)

const { y: scrollY } = useWindowScroll()
const hasTitleHeader = computed(() => Boolean(activePhoto.value?.caption || bskyUrl.value))
const showTitle = computed(() => scrollY.value >= 40)
const showDetails = computed(() => scrollY.value >= (hasTitleHeader.value ? 160 : 40))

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

function canUseViewerTransition(): boolean {
  return canUseViewTransitions()
}

function isHeroInViewport(): boolean {
  const el = heroFrameRef.value
  if (!el)
    return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight
}

function waitForHeroImageReady(timeoutMs = 120): Promise<void> {
  if (!import.meta.client)
    return Promise.resolve()
  const img = heroPhotoRef.value?.imgRef
  if (!img)
    return Promise.resolve()
  if (img.complete && img.naturalWidth > 0) {
    syncHeroImageLoaded()
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (settled)
        return
      settled = true
      if (timer)
        clearTimeout(timer)
      img.removeEventListener('load', finish)
      img.removeEventListener('error', finish)
      syncHeroImageLoaded()
      resolve()
    }
    timer = setTimeout(finish, timeoutMs)
    img.addEventListener('load', finish, { once: true })
    img.addEventListener('error', finish, { once: true })
  })
}

function cleanupViewerTransition(seq?: number) {
  if (seq !== undefined && seq !== viewerVtSeq)
    return
  activeViewerTransition = null
  viewerVtState.value = 'idle'
  viewerMorphPhoto.value = false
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
  const current = activeViewerTransition
  activeViewerTransition = null
  if (current) {
    try {
      current.skipTransition()
    }
    catch {}
    await current.finished.catch(() => {})
  }
  cleanupViewerTransition()
}

async function openViewer() {
  if (viewerVtState.value === 'opening')
    return
  if (viewerVtState.value === 'closing')
    await interruptViewerTransition()
  if (!activePhoto.value || viewerOpen.value)
    return
  if (!canUseViewerTransition()) {
    viewerRkey.value = activePhoto.value.rkey
    viewerOpen.value = true
    return
  }

  const seq = ++viewerVtSeq
  const morph = isHeroInViewport()
  releaseViewerScope = beginExclusiveTransition('viewer', () => {
    void interruptViewerTransition()
  })
  viewerRkey.value = activePhoto.value.rkey
  viewerMorphPhoto.value = morph
  viewerVtState.value = 'opening'
  const root = document.documentElement
  root.classList.add('vt-viewer')
  root.dataset.vtViewer = 'open'
  await nextTick()
  if (seq !== viewerVtSeq)
    return

  try {
    const transition = document.startViewTransition(async () => {
      viewerOpen.value = true
      await nextTick()
      if (morph)
        await viewerRef.value?.waitForImageReady?.(120)
    })
    activeViewerTransition = transition
    transition.ready.catch(() => {})
    await transition.finished
  }
  catch {
    if (seq === viewerVtSeq)
      viewerOpen.value = true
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

  if (!canUseViewerTransition()) {
    viewerRkey.value = null
    viewerOpen.value = false
    if (targetSwitched && selectedRkey) {
      skipNextViewTransitionOnce()
      void router.replace(targetPath).catch(() => {})
    }
    return
  }

  const seq = ++viewerVtSeq
  const canMorph = !viewerRef.value?.isZoomed && (targetSwitched || isHeroInViewport())
  releaseViewerScope = beginExclusiveTransition('viewer', () => {
    void interruptViewerTransition()
  })
  viewerMorphPhoto.value = canMorph
  viewerVtState.value = 'closing'
  const root = document.documentElement
  root.classList.add('vt-viewer')
  root.dataset.vtViewer = 'close'
  await nextTick()
  if (seq !== viewerVtSeq)
    return

  try {
    const transition = document.startViewTransition(async () => {
      viewerOpen.value = false
      viewerRkey.value = null
      if (targetSwitched && selectedRkey) {
        skipNextViewTransitionOnce()
        await router.replace(targetPath).catch(() => {})
        window.scrollTo(0, 0)
      }
      await nextTick()
      if (canMorph)
        await waitForHeroImageReady(120)
    })
    activeViewerTransition = transition
    transition.ready.catch(() => {})
    await transition.finished
  }
  catch {
    if (seq === viewerVtSeq) {
      viewerOpen.value = false
      viewerRkey.value = null
    }
  }
  finally {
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

function syncHeroImageLoaded() {
  const img = heroPhotoRef.value?.imgRef
  imageLoaded.value = Boolean(img?.complete && img.naturalWidth > 0)
}

function preloadAdjacentHeroImages() {
  if (!import.meta.client)
    return
  const format = preferredFormat.value
    ?? extractBlobFormatFromUrl(heroPhotoRef.value?.imgRef?.currentSrc)
    ?? preferredAdaptiveFormat.value
  if (!format)
    return
  for (const candidate of [prevPhoto.value, nextPhoto.value]) {
    const rawSrc = candidate?.url || candidate?.originalUrl
    if (rawSrc) {
      const img = new Image()
      img.src = getPreferredPhotoUrl(rawSrc, { width: 1200, format })
    }
  }
}

onMounted(() => {
  syncHeroImageLoaded()
  preloadAdjacentHeroImages()
})

watch(rkey, () => {
  clientSwitched.value = true
  if (viewerVtState.value === 'idle') {
    viewerOpen.value = false
    viewerRkey.value = null
  }
})

watch([rkey, () => activePhoto.value?.rkey], () => {
  syncHeroImageLoaded()
}, { flush: 'post' })

watch([prevPhoto, nextPhoto, preferredFormat], () => {
  preloadAdjacentHeroImages()
})

onUnmounted(() => {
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
            :class="activePhoto.width && activePhoto.height ? '' : 'w-fit'"
            :data-vt-hero="isHeroRouteTarget ? 'vt-photo' : undefined"
            :style="[frameStyle, heroFrameTransitionStyle]"
            @click="openViewer"
          >
            <div
              v-if="activePhoto.placeholder"
              :key="`placeholder:${activePhoto.rkey}`"
              aria-hidden="true"
              class="absolute inset-0 z-0 pointer-events-none transition-opacity duration-300"
              :class="imageLoaded ? 'opacity-0' : 'opacity-100'"
              :style="placeholderStyle"
            />
            <AdaptivePhoto
              :key="activePhoto.rkey"
              ref="heroPhotoRef"
              :src="activePhoto.url || activePhoto.originalUrl"
              :blob-width="1200"
              :alt="activePhoto.caption || activePhoto.rkey"
              :width="activePhoto.width"
              :height="activePhoto.height"
              decoding="async"
              :img-class="[
                activePhoto.width && activePhoto.height
                  ? 'no-preview relative z-1 block w-full h-full object-contain m-0! transition-opacity duration-200'
                  : 'no-preview relative z-1 block w-auto h-auto max-w-full max-h-[calc(100svh-14rem)] object-contain m-0! transition-opacity duration-200',
                clientSwitched && !imageLoaded ? 'opacity-0' : 'opacity-100',
              ].join(' ')"
              @load="imageLoaded = true"
              @error="imageLoaded = true"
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
          <PhotoExifPanel :photo="activePhoto" class="mb-5" />

          <div v-if="activePhoto.tags.length" class="flex flex-wrap items-center gap-x-3 gap-y-1 mb-6 text-sm">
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
            class="mt-5 flex items-center justify-between gap-4 text-sm print:hidden"
          >
            <NuxtLink
              v-if="prevPhoto"
              :to="getPhotoPath(prevPhoto)"
              class="inline-flex items-center gap-1 text-[var(--fg)] op55 hover:op100 no-underline! border-b-0! transition-opacity"
              @click="hintNextNavigationDirection('tab-left')"
            >
              <IconArrowLeft class="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Previous</span>
            </NuxtLink>
            <span v-else />

            <NuxtLink
              v-if="nextPhoto"
              :to="getPhotoPath(nextPhoto)"
              class="inline-flex items-center gap-1 text-[var(--fg)] op55 hover:op100 no-underline! border-b-0! transition-opacity ml-auto"
              @click="hintNextNavigationDirection('tab-right')"
            >
              <span>Next</span>
              <IconArrowRight class="w-4 h-4 shrink-0" aria-hidden="true" />
            </NuxtLink>
          </div>

          <CommentSection
            v-if="targetKey"
            :target-key="targetKey"
            :bsky-post-uri="activePhoto.bskyPostUri"
            :bsky-post-cid="activePhoto.bskyPostCid"
            :expected-count="activePhoto.commentCount"
          />

          <div data-markdown-ignore class="mt-8 print:hidden">
            <BackLink to="/photos" label="Back to photos" />
          </div>
        </div>
      </div>

      <PhotoViewer
        ref="viewerRef"
        :open="viewerOpen"
        :photos="viewerPhotos"
        :current-index="viewerIndex"
        :transitioning="viewerVtState !== 'idle'"
        :morph-photo="viewerMorphPhoto"
        @close="handleViewerClose"
        @index-change="handleViewerIndexChange"
      />
    </div>
  </article>
</template>

<style scoped>
.photo-reveal {
  opacity: 0;
  transform: translate3d(0, 18px, 0);
  pointer-events: none;
  transition:
    opacity 0.42s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.56s cubic-bezier(0.16, 1, 0.3, 1);
  will-change: opacity, transform;
}

.photo-reveal.is-revealed,
.photo-reveal:focus-within {
  opacity: 1;
  transform: translate3d(0, 0, 0);
  pointer-events: auto;
}

@media (prefers-reduced-motion: reduce), print {
  .photo-reveal {
    opacity: 1;
    transform: none;
    pointer-events: auto;
    transition: none;
  }
}
</style>
