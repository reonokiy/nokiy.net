<script setup lang="ts">
import type { PhotoItem } from '#shared/atproto'
import IconCheck from '~icons/ri/check-line'
import IconClose from '~icons/ri/close-line'
import IconAlert from '~icons/ri/error-warning-line'
import IconImage from '~icons/ri/image-line'
import IconLoader from '~icons/ri/loader-4-line'
import IconUploadCloud from '~icons/ri/upload-cloud-2-line'
import { getPhotoPath, isValidPhotoSlug, normalizePhotoSlug } from '#shared/atproto'
import {
  extractApiErrorMessage,
  invalidatePhotoCaches,
  isUnauthorizedError,
  parseDatetimeLocalToIso,
  PHOTO_LANGUAGE_OPTIONS,
  useAdminAuth,
  usePhotoTagSuggestions,
} from '~/logics/admin-auth'

interface UploadQueueItem {
  id: string
  file: File
  previewUrl: string
  previewFailed: boolean
  caption: string
  status: 'pending' | 'uploading' | 'done' | 'error'
  error?: string
  uploadedPhoto?: PhotoItem
}

const emit = defineEmits<{
  uploaded: [photo: PhotoItem]
}>()

const MAX_FILE_BYTES = 25 * 1024 * 1024
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/avif',
  'image/jxl',
])
const ALLOWED_EXTENSION_RE = /\.(?:jpe?g|png|webp|heic|heif|avif|jxl)$/i

const nuxtApp = useNuxtApp()
const adminAuth = useAdminAuth()
const tagSuggestions = usePhotoTagSuggestions()

const fileInputRef = ref<HTMLInputElement>()
const tagInputRef = ref<{ commitPending?: () => void }>()
const queue = ref<UploadQueueItem[]>([])
const dragDepth = ref(0)
const uploading = ref(false)
const errorBanner = ref('')

const slug = ref('')
const caption = ref('')
const location = ref('')
const tags = ref<string[]>([])
const takenAt = ref('')
const lang = ref('')
const crosspostBsky = ref(false)

const isDragging = computed(() => dragDepth.value > 0)
const pendingCount = computed(() => queue.value.filter(item => item.status === 'pending' || item.status === 'error').length)
const uploadedPhotos = computed(() =>
  queue.value
    .map(item => item.uploadedPhoto)
    .filter((photo): photo is PhotoItem => Boolean(photo)),
)
const hasFailedItems = computed(() => queue.value.some(item => item.status === 'error'))
const hasOnlyPendingFailed = computed(() => hasFailedItems.value && queue.value.every(item => item.status !== 'pending'))

function formatBytes(bytes: number): string {
  if (bytes < 1024)
    return `${bytes} B`
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function isSupportedImageFile(file: File): boolean {
  if (file.type && ALLOWED_MIME_TYPES.has(file.type.toLowerCase()))
    return true
  if (!file.type && ALLOWED_EXTENSION_RE.test(file.name))
    return true
  return ALLOWED_EXTENSION_RE.test(file.name) && file.type.startsWith('image/')
}

function revokeItemPreview(item: UploadQueueItem) {
  if (item.previewUrl)
    URL.revokeObjectURL(item.previewUrl)
}

function addFiles(files: FileList | File[]) {
  if (uploading.value)
    return

  errorBanner.value = ''
  const rejections: string[] = []

  for (const file of Array.from(files)) {
    if (!isSupportedImageFile(file)) {
      rejections.push(`Unsupported format for ${file.name}. Use JPEG, PNG, WebP, HEIC, HEIF, AVIF, or JXL.`)
      continue
    }
    if (file.size <= 0) {
      rejections.push(`${file.name} is empty.`)
      continue
    }
    if (file.size > MAX_FILE_BYTES) {
      rejections.push(`${file.name} exceeds the 25 MB upload limit.`)
      continue
    }

    queue.value.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      previewFailed: false,
      caption: '',
      status: 'pending',
    })
  }

  if (rejections.length)
    errorBanner.value = rejections[0]!
}

function removeItem(id: string) {
  if (uploading.value)
    return
  const idx = queue.value.findIndex(item => item.id === id)
  if (idx === -1)
    return
  revokeItemPreview(queue.value[idx]!)
  queue.value.splice(idx, 1)
}

function clearQueue() {
  if (uploading.value)
    return
  for (const item of queue.value)
    revokeItemPreview(item)
  queue.value = []
  slug.value = ''
  tags.value = []
  errorBanner.value = ''
}

function triggerFilePicker() {
  if (uploading.value)
    return
  fileInputRef.value?.click()
}

function handleFileInput(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.files?.length)
    addFiles(input.files)
  input.value = ''
}

function onDragEnter() {
  if (!uploading.value)
    dragDepth.value += 1
}

function onDragOver(event: DragEvent) {
  if (event.dataTransfer)
    event.dataTransfer.dropEffect = uploading.value ? 'none' : 'copy'
}

function onDragLeave() {
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}

function onDrop(event: DragEvent) {
  dragDepth.value = 0
  if (uploading.value)
    return
  if (event.dataTransfer?.files?.length)
    addFiles(event.dataTransfer.files)
}

async function handleUpload() {
  if (uploading.value || pendingCount.value === 0)
    return

  errorBanner.value = ''
  tagInputRef.value?.commitPending?.()

  const takenAtIso = parseDatetimeLocalToIso(takenAt.value)
  if (takenAtIso === null) {
    errorBanner.value = 'Please enter a valid date and time.'
    return
  }

  let normalizedSlug = ''
  if (queue.value.length === 1 && slug.value.trim()) {
    const candidate = normalizePhotoSlug(slug.value)
    if (!isValidPhotoSlug(candidate)) {
      errorBanner.value = 'Slug must use lowercase letters, numbers, and hyphens only.'
      return
    }
    normalizedSlug = candidate
  }

  uploading.value = true
  let anySucceeded = false

  try {
    for (const item of queue.value) {
      if (item.status !== 'pending' && item.status !== 'error')
        continue

      item.status = 'uploading'
      item.error = undefined

      const formData = new FormData()
      formData.append('file', item.file)

      if (normalizedSlug && queue.value.length === 1)
        formData.append('slug', normalizedSlug)
      const effectiveCaption = item.caption.trim() || caption.value.trim()
      if (effectiveCaption)
        formData.append('caption', effectiveCaption)
      if (location.value.trim())
        formData.append('location', location.value.trim())
      if (tags.value.length)
        formData.append('tags', JSON.stringify(tags.value))
      if (takenAtIso)
        formData.append('takenAt', takenAtIso)
      if (lang.value)
        formData.append('lang', lang.value)
      formData.append('crosspostBsky', crosspostBsky.value ? 'true' : 'false')

      try {
        const created = await $fetch<PhotoItem>('/api/photos/manage', {
          method: 'POST',
          body: formData,
          credentials: 'include',
        })
        item.status = 'done'
        item.uploadedPhoto = created
        anySucceeded = true
        const cachedAdminList = nuxtApp.payload.data['admin-photos'] as { items?: PhotoItem[], total?: number } | undefined
        const nextAdminItems = Array.isArray(cachedAdminList?.items)
          ? [created, ...cachedAdminList.items.filter(p => p.rkey !== created.rkey)]
          : null
        invalidatePhotoCaches(nuxtApp, created.rkey, [created.slug])
        if (nextAdminItems) {
          nuxtApp.payload.data['admin-photos'] = {
            ...cachedAdminList,
            items: nextAdminItems,
            total: Math.max(nextAdminItems.length, (cachedAdminList?.total ?? 0) + 1),
          }
        }
        nuxtApp.payload.data[`admin-photo:${created.rkey}`] = created
        emit('uploaded', created)
      }
      catch (err) {
        const message = extractApiErrorMessage(err, `Failed to upload ${item.file.name}`)
        item.status = 'error'
        item.error = message
        errorBanner.value = message
        if (isUnauthorizedError(err)) {
          void adminAuth.fetchSession(true)
          break
        }
      }
    }

    if (anySucceeded)
      await refreshNuxtData(['admin-photos', 'admin-photo-tag-facets', 'photos-gallery', 'timeline:all', 'timeline:photo'])
  }
  finally {
    uploading.value = false
  }
}

onUnmounted(() => {
  for (const item of queue.value)
    revokeItemPreview(item)
})
</script>

<template>
  <form class="space-y-5 font-sans" @submit.prevent="handleUpload">
    <input
      ref="fileInputRef"
      type="file"
      multiple
      accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,image/jxl"
      class="sr-only"
      @change="handleFileInput"
    >

    <div
      role="button"
      tabindex="0"
      aria-label="Select photos to upload"
      class="rounded-md border border-dashed px-4 py-8 text-center transition-colors select-none"
      :class="[
        uploading
          ? 'opacity-50 cursor-not-allowed border-zinc-200 dark:border-zinc-800'
          : isDragging
            ? 'cursor-copy border-zinc-500 dark:border-zinc-400 bg-zinc-500/8'
            : 'cursor-pointer border-zinc-300 dark:border-zinc-700 hover:border-zinc-500 dark:hover:border-zinc-500',
      ]"
      @click="triggerFilePicker"
      @keydown.enter.prevent="triggerFilePicker"
      @keydown.space.prevent="triggerFilePicker"
      @dragenter.prevent="onDragEnter"
      @dragover.prevent="onDragOver"
      @dragleave.prevent="onDragLeave"
      @drop.prevent="onDrop"
    >
      <IconUploadCloud class="w-6 h-6 opacity-55 mx-auto mb-2" aria-hidden="true" />
      <p class="m-0 text-sm font-medium text-zinc-800 dark:text-zinc-200">
        Drop photos here or click to select
      </p>
      <p class="m-0 mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        JPEG, PNG, WebP, HEIC, HEIF, AVIF, or JXL up to 25 MB
      </p>
    </div>

    <div v-if="queue.length" class="space-y-2.5">
      <div
        v-for="item in queue"
        :key="item.id"
        data-upload-item
        class="flex items-center gap-3.5 rounded-md border border-zinc-200/80 dark:border-zinc-800/80 bg-zinc-500/[0.02] dark:bg-zinc-400/[0.03] p-3 text-sm overflow-hidden"
      >
        <div class="w-16 h-16 rounded-md overflow-hidden shrink-0 bg-zinc-100 dark:bg-zinc-900 flex items-center justify-center">
          <img
            v-if="!item.previewFailed"
            :src="item.previewUrl"
            :alt="item.file.name"
            class="no-preview block w-full h-full object-cover m-0!"
            @error="item.previewFailed = true"
          >
          <IconImage v-else class="w-5 h-5 text-zinc-400" aria-hidden="true" />
        </div>

        <div class="min-w-0 flex-1 space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="truncate text-xs font-medium text-zinc-800 dark:text-zinc-200">
              {{ item.file.name }}
            </span>
            <span class="shrink-0 text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
              {{ formatBytes(item.file.size) }}
            </span>
          </div>

          <input
            v-if="queue.length > 1 && (item.status === 'pending' || item.status === 'error')"
            v-model="item.caption"
            type="text"
            maxlength="1000"
            :disabled="uploading"
            :aria-label="`Caption for ${item.file.name}`"
            placeholder="Caption override..."
            class="w-full bg-transparent border-0 border-b border-zinc-200 dark:border-zinc-800 focus:border-zinc-500 dark:focus:border-zinc-400 px-0 py-0.5 text-xs text-zinc-800 dark:text-zinc-200 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 outline-none transition-colors"
          >

          <div class="flex items-center justify-between gap-2 text-xs">
            <span v-if="item.status === 'pending'" class="text-zinc-500 dark:text-zinc-400">
              Pending
            </span>
            <span
              v-else-if="item.status === 'uploading'"
              class="inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-300"
            >
              <IconLoader class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              Uploading...
            </span>
            <span
              v-else-if="item.status === 'done'"
              class="inline-flex items-center gap-3 text-emerald-700 dark:text-emerald-400"
            >
              <span class="inline-flex items-center gap-1 font-medium">
                <IconCheck class="w-3.5 h-3.5" aria-hidden="true" />
                Uploaded
              </span>
              <NuxtLink
                v-if="item.uploadedPhoto"
                :to="`/admin/photos/${item.uploadedPhoto.rkey}`"
                class="no-underline text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                Edit
              </NuxtLink>
              <NuxtLink
                v-if="item.uploadedPhoto"
                :to="getPhotoPath(item.uploadedPhoto)"
                class="no-underline text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                View
              </NuxtLink>
            </span>
            <span v-else class="text-red-600 dark:text-red-400 truncate">
              {{ item.error || 'Upload failed' }}
            </span>

            <button
              v-if="item.status !== 'uploading' && !uploading"
              type="button"
              :aria-label="`Remove ${item.file.name}`"
              class="p-1 rounded border-0 bg-transparent text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer transition-colors"
              @click="removeItem(item.id)"
            >
              <IconClose class="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div class="sm:col-span-2">
        <label for="upload-photo-caption" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
          Caption
        </label>
        <textarea
          id="upload-photo-caption"
          v-model="caption"
          rows="2"
          maxlength="1000"
          :disabled="uploading"
          placeholder="Describe this photo..."
          class="w-full rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-900/40 px-3 py-2 text-sm font-sans text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:border-zinc-500 dark:focus:border-zinc-400 focus:ring-2 focus:ring-zinc-500/15 outline-none resize-y transition-colors"
        />
      </div>

      <div v-if="queue.length <= 1" class="sm:col-span-2">
        <label for="upload-photo-slug" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
          Slug
        </label>
        <UiSlugInput
          id="upload-photo-slug"
          v-model="slug"
          :disabled="uploading"
          placeholder="Auto-generated if left blank"
        />
      </div>

      <div>
        <label for="upload-photo-location" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
          Location
        </label>
        <UiLocationInput
          id="upload-photo-location"
          v-model="location"
          :disabled="uploading"
          placeholder="Tokyo, Japan (or auto from EXIF GPS)"
        />
      </div>

      <div>
        <label for="upload-photo-tags" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
          Tags
        </label>
        <UiTagInput
          id="upload-photo-tags"
          ref="tagInputRef"
          v-model="tags"
          :suggestions="tagSuggestions"
          :disabled="uploading"
          placeholder="Add tag..."
        />
      </div>

      <div>
        <label for="upload-photo-taken-at" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
          Taken at
        </label>
        <UiDateTimePicker
          id="upload-photo-taken-at"
          v-model="takenAt"
          :disabled="uploading"
        />
      </div>

      <div>
        <label for="upload-photo-lang" class="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
          Language
        </label>
        <UiSelect
          id="upload-photo-lang"
          v-model="lang"
          :options="PHOTO_LANGUAGE_OPTIONS"
          :disabled="uploading"
        />
      </div>
    </div>

    <div class="pt-0.5">
      <UiCheckbox
        id="upload-photo-crosspost"
        v-model="crosspostBsky"
        :disabled="uploading"
        label="Share note with image link"
        description="Cross-post this photo to Bluesky"
      />
    </div>

    <div
      v-if="errorBanner"
      role="alert"
      class="rounded-md border border-red-300/70 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
    >
      <IconAlert class="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
      <span>{{ errorBanner }}</span>
    </div>

    <div
      v-if="uploadedPhotos.length && !uploading"
      role="status"
      class="rounded-md border border-emerald-300/60 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/25 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300 flex flex-wrap items-center justify-between gap-2"
    >
      <span class="inline-flex items-center gap-1.5 font-medium">
        <IconCheck class="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{{ uploadedPhotos.length === 1 ? '1 photo uploaded.' : `${uploadedPhotos.length} photos uploaded.` }}</span>
      </span>
      <span class="inline-flex items-center gap-3">
        <NuxtLink
          v-if="uploadedPhotos.length === 1"
          :to="`/admin/photos/${uploadedPhotos[0]!.rkey}`"
          class="no-underline text-inherit hover:opacity-80"
        >
          Edit metadata
        </NuxtLink>
        <NuxtLink
          v-if="uploadedPhotos.length === 1"
          :to="getPhotoPath(uploadedPhotos[0]!)"
          class="no-underline text-inherit hover:opacity-80"
        >
          View public
        </NuxtLink>
        <NuxtLink
          to="/admin/photos"
          class="no-underline text-inherit hover:opacity-80"
        >
          Manage photos
        </NuxtLink>
        <NuxtLink
          to="/photos"
          class="no-underline text-inherit hover:opacity-80"
        >
          View gallery
        </NuxtLink>
      </span>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
      <div>
        <button
          v-if="queue.length && !uploading"
          type="button"
          class="px-0 py-1 border-0 bg-transparent text-xs font-sans text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 cursor-pointer transition-colors"
          @click="clearQueue"
        >
          Clear queue
        </button>
      </div>

      <div class="flex items-center gap-2.5">
        <NuxtLink
          to="/admin/photos"
          class="px-3 py-1.5 rounded-md border border-zinc-200 dark:border-zinc-800 bg-transparent text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600 no-underline transition-colors"
        >
          Back to library
        </NuxtLink>
        <button
          type="submit"
          :disabled="uploading || pendingCount === 0"
          class="px-3.5 py-1.5 rounded-md border border-zinc-800 dark:border-zinc-200 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <IconLoader v-if="uploading" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          <span>{{ uploading ? 'Uploading...' : (hasOnlyPendingFailed ? 'Retry upload' : 'Upload') }}</span>
        </button>
      </div>
    </div>
  </form>
</template>
