<script setup lang="ts">
const route = useRoute()
</script>

<template>
  <img v-if="route.path !== '/watch'" class="dark:hidden" src="/logo.svg" alt="reonokiy @ nokiy.net">
  <img :class="route.path === '/watch' ? '' : 'hidden dark:block'" src="/logo-dark.svg" alt="reonokiy @ nokiy.net">
</template>
