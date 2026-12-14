<script setup lang="ts">
const route = useRoute()

const errorMessage = computed(() => {
  const raw = route.query.message
  if (typeof raw === 'string' && raw.trim())
    return raw.trim()
  if (Array.isArray(raw) && typeof raw[0] === 'string' && raw[0].trim())
    return raw[0].trim()
  return 'Bluesky sign-in failed, please try again.'
})
</script>

<template>
  <div class="prose m-auto py-12 text-center">
    <div role="alert" class="space-y-4 font-mono text-sm">
      <p class="text-red-600 dark:text-red-400">
        Sign-in failed: {{ errorMessage }}
      </p>
      <p class="m-0!">
        <BackLink to="/" label="Back to home" />
      </p>
    </div>
  </div>
</template>
