<script setup lang="ts">
defineProps<{ fullWidth?: boolean }>()
</script>

<template>
  <div :class="fullWidth ? '' : 'prose m-auto slide-enter-content'">
    <slot />
  </div>
</template>
