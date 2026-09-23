<script setup lang="ts">
import { useRoute } from 'vue-router'
import { usePreferences } from '../logics'

const { englishOnly, showHidden } = usePreferences()

const inactiveStyle = 'opacity-20 hover:opacity-50'
const activeStyle = 'opacity-100 underline'

const route = useRoute()
</script>

<template>
  <div class="prose m-auto mb-8 select-none animate-none! op100!">
    <div data-markdown-ignore flex="~ row gap-4" mb2>
      <button flex="~ gap1" items-center op30 text-sm @click="englishOnly = !englishOnly">
        <div :i="englishOnly ? 'carbon-checkbox-checked' : 'carbon-checkbox'" />
        English Only
      </button>
      <button flex="~ gap1" items-center op30 text-sm @click="showHidden = !showHidden">
        <div :i="showHidden ? 'carbon-checkbox-checked' : 'carbon-checkbox'" />
        Show Hidden
      </button>
    </div>

    <div mb-0 flex="~ col gap-1 sm:row sm:gap-3 wrap" text-3xl>
      <RouterLink to="/posts" class="!border-none" :class="route.path === '/posts' ? activeStyle : inactiveStyle">
        Blog
      </RouterLink>
    </div>
  </div>
</template>
