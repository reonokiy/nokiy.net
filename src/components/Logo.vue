<script setup lang="ts">
import { isDark } from '~/logics'
</script>

<template>
  <img v-show="!isDark" src="/logo.svg" alt="reonokiy @ nokiy.net">
  <img v-show="isDark" src="/logo-dark.svg" alt="reonokiy @ nokiy.net">
</template>
