<script setup lang="ts">
import { isDark } from '~/logics'

const route = useRoute()
const useDarkLogo = computed(() => isDark.value || route.path === '/watch')
</script>

<template>
  <img v-show="!useDarkLogo" src="/logo.svg" alt="reonokiy @ nokiy.net">
  <img v-show="useDarkLogo" src="/logo-dark.svg" alt="reonokiy @ nokiy.net">
</template>
