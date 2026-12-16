<script setup lang="ts">
import IconCheck from '~icons/ri/check-line'
import IconShare from '~icons/ri/share-2-line'

const props = withDefaults(defineProps<{
  title?: string
  text?: string
  url?: string
  label?: string
}>(), {
  label: 'Share',
})

const copied = ref(false)
let resetTimer: ReturnType<typeof setTimeout> | null = null

function markCopied() {
  copied.value = true
  if (resetTimer)
    clearTimeout(resetTimer)
  resetTimer = setTimeout(() => {
    copied.value = false
    resetTimer = null
  }, 1800)
}

function resolveShareUrl(): string {
  if (!import.meta.client)
    return props.url || ''
  if (!props.url)
    return window.location.href
  try {
    return new URL(props.url, window.location.origin).href
  }
  catch {
    return window.location.href
  }
}

async function copyUrlToClipboard(url: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(url)
      return true
    }
    catch {}
  }

  try {
    const input = document.createElement('textarea')
    input.value = url
    input.setAttribute('readonly', '')
    input.style.position = 'fixed'
    input.style.opacity = '0'
    input.style.pointerEvents = 'none'
    document.body.append(input)
    input.select()
    const ok = document.execCommand('copy')
    input.remove()
    return ok
  }
  catch {
    return false
  }
}

async function handleShare() {
  if (!import.meta.client)
    return

  const url = resolveShareUrl()
  const payload: ShareData = {
    url,
    ...(props.title ? { title: props.title } : {}),
    ...(props.text ? { text: props.text } : {}),
  }

  if (typeof navigator.share === 'function') {
    const canShare = typeof navigator.canShare !== 'function' || navigator.canShare(payload)
    if (canShare) {
      try {
        await navigator.share(payload)
        return
      }
      catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError')
          return
      }
    }
  }

  if (await copyUrlToClipboard(url))
    markCopied()
}

onUnmounted(() => {
  if (resetTimer) {
    clearTimeout(resetTimer)
    resetTimer = null
  }
})
</script>

<template>
  <button
    type="button"
    class="share-btn group inline-flex items-center gap-1.5 bg-transparent border-0 p-0 text-sm font-sans text-inherit op50 hover:op90 cursor-pointer transition-[opacity,transform] duration-200 active:scale-96"
    :aria-label="copied ? 'Link copied' : label"
    @click="handleShare"
  >
    <IconCheck
      v-if="copied"
      class="w-3.5 h-3.5 shrink-0"
      aria-hidden="true"
    />
    <IconShare
      v-else
      class="w-3.5 h-3.5 shrink-0 transition-transform duration-200 group-hover:-translate-y-0.5"
      aria-hidden="true"
    />
    <span aria-live="polite">{{ copied ? 'Copied' : label }}</span>
  </button>
</template>

<style scoped>
@media (prefers-reduced-motion: reduce) {
  .share-btn,
  .share-btn svg {
    transition: none;
    transform: none;
  }
}
</style>
