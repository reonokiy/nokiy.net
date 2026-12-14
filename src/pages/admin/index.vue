<script setup lang="ts">
import { setResponseHeader } from 'h3'

if (import.meta.server) {
  const event = useRequestEvent()
  if (event) {
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
    setResponseHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
  }
}

await navigateTo('/admin/photos', { replace: true, redirectCode: 302 })
</script>

<template>
  <div class="prose m-auto py-12 font-mono text-sm op60">
    Redirecting to /admin/photos...
  </div>
</template>
