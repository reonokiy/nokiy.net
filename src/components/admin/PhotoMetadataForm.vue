<script setup lang="ts">
import type { PhotoItem, PhotoMetadataUpdateInput, SiteRuntimeConfig } from '#shared/atproto'
import IconDimensions from '~icons/ri/aspect-ratio-line'
import IconBluesky from '~icons/ri/bluesky-line'
import IconCalendar from '~icons/ri/calendar-line'
import IconCheck from '~icons/ri/check-line'
import IconDelete from '~icons/ri/delete-bin-line'
import IconAlert from '~icons/ri/error-warning-line'
import IconExternalLink from '~icons/ri/external-link-line'
import IconImage from '~icons/ri/image-line'
import IconLoader from '~icons/ri/loader-4-line'
import {
  bskyPostWebUrl,
  DEFAULT_BSKY_HANDLE,
  getPhotoPath,
  isValidPhotoSlug,
  normalizePhotoSlug,
} from '#shared/atproto'
import {
  formatPhotoDate,
  getPhotoAspectStyle,
  getPhotoPlaceholderStyle,
} from '~/components/photos/helpers'
import {
  extractApiErrorMessage,
  formatDatetimeLocalValue,
  invalidatePhotoCaches,
  isUnauthorizedError,
  parseDatetimeLocalToIso,
  PHOTO_LANGUAGE_OPTIONS,
  useAdminAuth,
  usePhotoTagSuggestions,
} from '~/logics/admin-auth'
import { getPayloadCachedData } from '~/logics/cache'
import { useViewTransitionTarget } from '~/logics/view-transition'

const props = defineProps<{
  photo: PhotoItem
}>()

const emit = defineEmits<{
  saved: [photo: PhotoItem]
  deleted: [rkey: string]
}>()

const nuxtApp = useNuxtApp()
const adminAuth = useAdminAuth()
const tagSuggestions = usePhotoTagSuggestions()
const { heroStyle } = useViewTransitionTarget()

const { data: configData } = useFetch<SiteRuntimeConfig>('/api/config', {
  key: 'site-runtime-config',
  getCachedData: getPayloadCachedData,
})

const imageLoaded = ref(false)
const previewPhotoRef = ref<{ imgRef?: HTMLImageElement }>()
const tagInputRef = ref<{ commitPending?: () => void }>()
const saving = ref(false)
const savedNotice = ref(false)
const errorMessage = ref('')
const confirmDelete = ref(false)
const deleting = ref(false)
const deleteError = ref('')

let savedNoticeTimer: ReturnType<typeof setTimeout> | null = null
let syncingForm = false

function clearSavedNotice() {
  if (savedNoticeTimer) {
    clearTimeout(savedNoticeTimer)
    savedNoticeTimer = null
  }
  savedNotice.value = false
}

function showSavedNotice() {
  clearSavedNotice()
  savedNotice.value = true
  savedNoticeTimer = setTimeout(() => {
    savedNoticeTimer = null
    savedNotice.value = false
  }, 2600)
}

const isHydrated = ref(false)
const initialTakenAtLocal = ref('')
const initialTakenAtIso = ref('')

const form = reactive({
  slug: '',
  caption: '',
  location: '',
  takenAt: '',
  tags: [] as string[],
  lang: '',
  camera: '',
  lens: '',
  focalLength: '',
  aperture: '',
  shutter: '',
  iso: '',
})

const knownLanguages = new Set<string>(PHOTO_LANGUAGE_OPTIONS.map(opt => opt.value))
const languageOptions = computed(() => {
  if (form.lang && !knownLanguages.has(form.lang))
    return [...PHOTO_LANGUAGE_OPTIONS, { value: form.lang, label: form.lang }]
  return PHOTO_LANGUAGE_OPTIONS
})
const bskyHandle = computed(() => configData.value?.bskyHandle || DEFAULT_BSKY_HANDLE)
const bskyUrl = computed(() => bskyPostWebUrl(props.photo.bskyPostUri, bskyHandle.value))
const displayDate = computed(() => formatPhotoDate(props.photo))
const placeholderStyle = computed(() => getPhotoPlaceholderStyle(props.photo))
const frameStyle = computed(() => getPhotoAspectStyle(props.photo))

function syncFormFromPhoto(photo: PhotoItem) {
  syncingForm = true
  form.slug = photo.slug ?? ''
  form.caption = photo.caption ?? ''
  form.location = photo.location ?? ''
  const formattedTakenAt = isHydrated.value ? formatDatetimeLocalValue(photo.takenAt) : ''
  form.takenAt = formattedTakenAt
  initialTakenAtLocal.value = formattedTakenAt
  initialTakenAtIso.value = photo.takenAt ?? ''
  form.tags = [...photo.tags]
  form.lang = photo.lang ?? ''
  form.camera = photo.camera ?? photo.exif.camera ?? ''
  form.lens = photo.lens ?? photo.exif.lens ?? ''
  form.focalLength = photo.exif.focalLength ?? ''
  form.aperture = photo.exif.aperture ?? ''
  form.shutter = photo.exif.shutter ?? ''
  form.iso = photo.exif.iso != null ? String(photo.exif.iso) : ''
  errorMessage.value = ''
  nextTick(() => {
    syncingForm = false
  })
}

function syncPreviewLoaded() {
  const img = previewPhotoRef.value?.imgRef
  if (img?.complete && img.naturalWidth > 0)
    imageLoaded.value = true
}

async function handleSave() {
  if (saving.value)
    return

  errorMessage.value = ''
  clearSavedNotice()
  tagInputRef.value?.commitPending?.()

  let resolvedTakenAt = ''
  if (form.takenAt === initialTakenAtLocal.value) {
    resolvedTakenAt = initialTakenAtIso.value
  }
  else {
    const parsedTakenAt = parseDatetimeLocalToIso(form.takenAt)
    if (parsedTakenAt === null) {
      errorMessage.value = 'Please enter a valid date and time.'
      return
    }
    resolvedTakenAt = parsedTakenAt
  }

  let resolvedSlug = ''
  const rawSlug = form.slug.trim()
  if (rawSlug) {
    const normalizedSlug = normalizePhotoSlug(rawSlug)
    if (!isValidPhotoSlug(normalizedSlug)) {
      errorMessage.value = 'Slug must use lowercase letters, numbers, and hyphens only.'
      return
    }
    resolvedSlug = normalizedSlug
  }

  let resolvedIso: number | null = null
  const isoTrimmed = form.iso.trim()
  if (isoTrimmed) {
    const parsedIso = Number(isoTrimmed)
    if (!Number.isInteger(parsedIso) || parsedIso <= 0 || parsedIso > 10_000_000) {
      errorMessage.value = 'ISO must be a positive whole number.'
      return
    }
    resolvedIso = parsedIso
  }

  const patch: PhotoMetadataUpdateInput = {
    slug: resolvedSlug,
    caption: form.caption.trim(),
    location: form.location.trim(),
    takenAt: resolvedTakenAt,
    tags: [...form.tags],
    lang: form.lang.trim(),
    camera: form.camera.trim(),
    lens: form.lens.trim(),
    focalLength: form.focalLength.trim(),
    aperture: form.aperture.trim(),
    shutter: form.shutter.trim(),
    iso: resolvedIso,
  }

  saving.value = true
  try {
    const updated = await $fetch<PhotoItem>(`/api/photos/${encodeURIComponent(props.photo.rkey)}`, {
      method: 'PATCH',
      body: patch,
      credentials: 'include',
    })
    const cachedAdminList = nuxtApp.payload.data['admin-photos'] as { items?: PhotoItem[], total?: number } | undefined
    const nextAdminItems = Array.isArray(cachedAdminList?.items)
      ? cachedAdminList.items.map(item => item.rkey === updated.rkey ? updated : item)
      : null
    invalidatePhotoCaches(nuxtApp, props.photo.rkey, [props.photo.slug, updated.slug])
    if (nextAdminItems) {
      nuxtApp.payload.data['admin-photos'] = {
        ...cachedAdminList,
        items: nextAdminItems,
      }
    }
    nuxtApp.payload.data[`admin-photo:${updated.rkey}`] = updated
    await refreshNuxtData(['admin-photo-tag-facets', 'photos-gallery', 'timeline:all', 'timeline:photo'])
    showSavedNotice()
    emit('saved', updated)
  }
  catch (err) {
    errorMessage.value = extractApiErrorMessage(err, 'Failed to update photo metadata')
    if (isUnauthorizedError(err))
      void adminAuth.fetchSession(true)
  }
  finally {
    saving.value = false
  }
}

async function handleDelete() {
  if (deleting.value)
    return
  deleting.value = true
  deleteError.value = ''
  try {
    await $fetch(`/api/photos/${encodeURIComponent(props.photo.rkey)}`, {
      method: 'DELETE',
      credentials: 'include',
    })
    const cachedAdminList = nuxtApp.payload.data['admin-photos'] as { items?: PhotoItem[], total?: number } | undefined
    const remainingAdminItems = Array.isArray(cachedAdminList?.items)
      ? cachedAdminList.items.filter(item => item.rkey !== props.photo.rkey)
      : null
    invalidatePhotoCaches(nuxtApp, props.photo.rkey, [props.photo.slug])
    if (remainingAdminItems) {
      nuxtApp.payload.data['admin-photos'] = {
        ...cachedAdminList,
        items: remainingAdminItems,
        total: Math.max(0, (cachedAdminList?.total ?? remainingAdminItems.length + 1) - 1),
      }
    }
    await refreshNuxtData(['admin-photo-tag-facets', 'photos-gallery', 'timeline:all', 'timeline:photo'])
    emit('deleted', props.photo.rkey)
  }
  catch (err) {
    deleteError.value = extractApiErrorMessage(err, 'Failed to delete photo')
    if (isUnauthorizedError(err))
      void adminAuth.fetchSession(true)
  }
  finally {
    deleting.value = false
  }
}

watch(
  () => props.photo,
  (next, prev) => {
    if (next) {
      if (prev && prev.rkey !== next.rkey) {
        imageLoaded.value = false
        clearSavedNotice()
        confirmDelete.value = false
        deleteError.value = ''
      }
      syncFormFromPhoto(next)
    }
  },
  { immediate: true },
)

watch(
  form,
  () => {
    if (!syncingForm && savedNotice.value)
      clearSavedNotice()
  },
  { deep: true },
)

onMounted(() => {
  isHydrated.value = true
  syncingForm = true
  const formattedTakenAt = formatDatetimeLocalValue(props.photo.takenAt)
  form.takenAt = formattedTakenAt
  initialTakenAtLocal.value = formattedTakenAt
  nextTick(() => {
    syncingForm = false
  })
  syncPreviewLoaded()
})

onUnmounted(() => {
  clearSavedNotice()
})
</script>

<template>
  <div class="space-y-6 font-sans">
    <div class="py-5 sm:py-8 px-4 sm:px-8 flex justify-center">
      <div
        class="relative isolate overflow-hidden rounded-sm bg-zinc-100/60 dark:bg-zinc-900/60 w-fit max-w-full max-h-56vh flex items-center justify-center"
        :style="[frameStyle, heroStyle(`admin-photo:${photo.rkey}`, 'vt-photo')]"
      >
        <div
          v-if="photo.placeholder"
          aria-hidden="true"
          class="absolute inset-0 z-0 pointer-events-none transition-opacity duration-300"
          :class="imageLoaded ? 'opacity-0' : 'opacity-100'"
          :style="placeholderStyle"
        />
        <AdaptivePhoto
          ref="previewPhotoRef"
          :src="photo.url || photo.originalUrl"
          :blob-width="1200"
          :lossless="false"
          :alt="photo.caption || photo.rkey"
          :width="photo.width"
          :height="photo.height"
          loading="eager"
          decoding="sync"
          img-class="no-preview relative z-1 block w-auto h-auto max-w-full max-h-56vh object-contain m-0!"
          @load="imageLoaded = true"
          @error="imageLoaded = true"
        />
      </div>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3 text-xs font-sans">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-zinc-500 dark:text-zinc-400">
        <span v-if="displayDate" class="inline-flex items-center gap-1.5">
          <IconCalendar class="w-3.5 h-3.5 shrink-0 opacity-75" aria-hidden="true" />
          <time :datetime="photo.takenAt || photo.createdAt" class="tabular-nums">{{ displayDate }}</time>
        </span>
        <span v-if="photo.width && photo.height" class="inline-flex items-center gap-1.5 tabular-nums">
          <IconDimensions class="w-3.5 h-3.5 shrink-0 opacity-75" aria-hidden="true" />
          <span>{{ photo.width }} × {{ photo.height }}</span>
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <NuxtLink
          :to="getPhotoPath(photo)"
          class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600 hover:text-zinc-900 dark:hover:text-zinc-100 no-underline transition-colors"
        >
          <IconExternalLink class="w-3.5 h-3.5" aria-hidden="true" />
          <span>View public</span>
        </NuxtLink>
        <a
          v-if="photo.originalUrl"
          :href="photo.originalUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600 hover:text-zinc-900 dark:hover:text-zinc-100 no-underline transition-colors"
        >
          <IconImage class="w-3.5 h-3.5" aria-hidden="true" />
          <span>Original</span>
        </a>
        <a
          v-if="bskyUrl"
          :href="bskyUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600 hover:text-zinc-900 dark:hover:text-zinc-100 no-underline transition-colors"
        >
          <IconBluesky class="w-3.5 h-3.5" aria-hidden="true" />
          <span>Bluesky</span>
        </a>
      </div>
    </div>

    <form class="space-y-4" @submit.prevent="handleSave">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div class="sm:col-span-2">
          <label for="edit-photo-caption" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
            Caption
          </label>
          <textarea
            id="edit-photo-caption"
            v-model="form.caption"
            rows="2"
            maxlength="1000"
            :disabled="saving || deleting"
            placeholder="Describe this photo..."
            class="w-full rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-900/40 px-3 py-2 text-sm font-sans text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:border-zinc-500 dark:focus:border-zinc-400 focus:ring-2 focus:ring-zinc-500/15 outline-none resize-y transition-colors"
          />
        </div>

        <div class="sm:col-span-2">
          <label for="edit-photo-slug" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
            Slug
          </label>
          <UiSlugInput
            id="edit-photo-slug"
            v-model="form.slug"
            :disabled="saving || deleting"
            :placeholder="photo.rkey"
          />
        </div>

        <div>
          <label for="edit-photo-location" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
            Location
          </label>
          <UiLocationInput
            id="edit-photo-location"
            v-model="form.location"
            :disabled="saving || deleting"
            placeholder="Tokyo, Japan"
          />
        </div>

        <div>
          <label for="edit-photo-taken-at" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
            Taken at
          </label>
          <UiDateTimePicker
            id="edit-photo-taken-at"
            v-model="form.takenAt"
            :include-seconds="true"
            :disabled="saving || deleting"
          />
        </div>

        <div>
          <label for="edit-photo-tags" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
            Tags
          </label>
          <UiTagInput
            id="edit-photo-tags"
            ref="tagInputRef"
            v-model="form.tags"
            :suggestions="tagSuggestions"
            :disabled="saving || deleting"
            placeholder="Add tag..."
          />
        </div>

        <div>
          <label for="edit-photo-lang" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
            Language
          </label>
          <UiSelect
            id="edit-photo-lang"
            v-model="form.lang"
            :options="languageOptions"
            :disabled="saving || deleting"
          />
        </div>

        <div>
          <label for="edit-photo-camera" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
            Camera
          </label>
          <UiGearInput
            id="edit-photo-camera"
            v-model="form.camera"
            kind="camera"
            :disabled="saving || deleting"
            placeholder="Sony Alpha 6400"
          />
        </div>

        <div>
          <label for="edit-photo-lens" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
            Lens
          </label>
          <UiGearInput
            id="edit-photo-lens"
            v-model="form.lens"
            kind="lens"
            :camera="form.camera"
            :disabled="saving || deleting"
            placeholder="Sony FE 35mm f/1.8"
          />
        </div>

        <div class="sm:col-span-2 grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label for="edit-photo-focal" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
              Focal length
            </label>
            <UiExposureInput
              id="edit-photo-focal"
              v-model="form.focalLength"
              kind="focal"
              :lens="form.lens"
              :disabled="saving || deleting"
              placeholder="35"
            />
          </div>

          <div>
            <label for="edit-photo-aperture" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
              Aperture
            </label>
            <UiExposureInput
              id="edit-photo-aperture"
              v-model="form.aperture"
              kind="aperture"
              :lens="form.lens"
              :disabled="saving || deleting"
              placeholder="1.8"
            />
          </div>

          <div>
            <label for="edit-photo-shutter" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
              Shutter
            </label>
            <UiExposureInput
              id="edit-photo-shutter"
              v-model="form.shutter"
              kind="shutter"
              :disabled="saving || deleting"
              placeholder="1/250"
            />
          </div>

          <div>
            <label for="edit-photo-iso" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
              ISO
            </label>
            <UiExposureInput
              id="edit-photo-iso"
              v-model="form.iso"
              kind="iso"
              :disabled="saving || deleting"
              placeholder="100"
            />
          </div>
        </div>
      </div>

      <div
        v-if="errorMessage"
        role="alert"
        class="rounded-md border border-red-300/70 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
      >
        <IconAlert class="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <span>{{ errorMessage }}</span>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
        <div class="text-xs">
          <button
            v-if="!confirmDelete"
            type="button"
            :disabled="saving || deleting"
            class="inline-flex items-center gap-1 bg-transparent border-0 p-0 font-sans text-zinc-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400 cursor-pointer transition-colors disabled:opacity-40"
            @click="confirmDelete = true; deleteError = ''"
          >
            <IconDelete class="w-3.5 h-3.5" aria-hidden="true" />
            <span>Delete photo</span>
          </button>
          <span v-else class="inline-flex items-center gap-2.5">
            <button
              type="button"
              :disabled="deleting"
              class="inline-flex items-center gap-1 bg-transparent border-0 p-0 font-sans text-red-600 dark:text-red-400 hover:underline underline-offset-4 cursor-pointer disabled:op40 disabled:cursor-not-allowed"
              @click="handleDelete"
            >
              <IconLoader
                v-if="deleting"
                class="w-3.5 h-3.5 animate-spin"
                aria-hidden="true"
              />
              <span>{{ deleting ? 'Deleting...' : 'Confirm delete' }}</span>
            </button>
            <button
              type="button"
              :disabled="deleting"
              class="bg-transparent border-0 p-0 font-sans text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 cursor-pointer disabled:op40 disabled:cursor-not-allowed"
              @click="confirmDelete = false; deleteError = ''"
            >
              Cancel
            </button>
          </span>
        </div>

        <div class="flex items-center gap-3">
          <Transition name="saved-fade">
            <span
              v-if="savedNotice"
              role="status"
              class="inline-flex items-center gap-1 text-xs font-sans text-emerald-600 dark:text-emerald-400 select-none"
            >
              <IconCheck class="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Saved</span>
            </span>
          </Transition>

          <button
            type="submit"
            :disabled="saving || deleting"
            class="min-w-[6.75rem] justify-center px-3.5 py-1.5 rounded-md border border-zinc-800 dark:border-zinc-200 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium font-sans inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <IconLoader v-if="saving" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            <span>{{ saving ? 'Saving...' : 'Save changes' }}</span>
          </button>
        </div>
      </div>

      <p
        v-if="deleteError"
        role="alert"
        class="text-xs text-red-600 dark:text-red-400 m-0"
      >
        {{ deleteError }}
      </p>
    </form>
  </div>
</template>

<style scoped>
.saved-fade-enter-active {
  transition:
    opacity 180ms cubic-bezier(0.16, 1, 0.3, 1),
    transform 180ms cubic-bezier(0.16, 1, 0.3, 1);
}

.saved-fade-leave-active {
  transition:
    opacity 220ms cubic-bezier(0.4, 0, 1, 1),
    transform 220ms cubic-bezier(0.4, 0, 1, 1);
}

.saved-fade-enter-from {
  opacity: 0;
  transform: translate3d(6px, 0, 0);
}

.saved-fade-leave-to {
  opacity: 0;
  transform: translate3d(-4px, 0, 0);
}
</style>
