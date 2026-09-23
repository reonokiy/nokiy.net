<script setup lang='ts'>
import IconMoon from '~icons/ri/moon-line'
import IconSun from '~icons/ri/sun-line'
import { usePreferences } from '~/logics'

const { toggleDark } = usePreferences()
</script>

<template>
  <a class="select-none" title="Toggle Color Scheme" @click="toggleDark">
    <IconSun class="theme-icon theme-sun" aria-hidden="true" />
    <IconMoon class="theme-icon theme-moon" aria-hidden="true" />
  </a>
</template>

<style scoped>
.theme-icon {
  display: inline-block;
  width: 1.2em;
  height: 1.2em;
  vertical-align: text-bottom;
}

.theme-moon,
:global(.dark) .theme-sun {
  display: none;
}

:global(.dark) .theme-moon {
  display: inline-block;
}
</style>
