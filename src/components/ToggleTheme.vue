<script setup lang='ts'>
import IconMoon from '~icons/ri/moon-line'
import IconSun from '~icons/ri/sun-line'
import { usePreferences } from '~/logics'

const { toggleDark } = usePreferences()
</script>

<template>
  <button
    type="button"
    class="theme-toggle select-none"
    title="Toggle Color Scheme"
    aria-label="Toggle Color Scheme"
    @click="toggleDark"
  >
    <IconSun class="theme-icon theme-sun" aria-hidden="true" />
    <IconMoon class="theme-icon theme-moon" aria-hidden="true" />
  </button>
</template>

<style scoped>
.theme-toggle {
  cursor: pointer;
  background: transparent;
  border: 0;
  padding: 0;
  color: inherit;
  transition: opacity 0.2s ease;
  opacity: 0.6;
  outline: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.theme-toggle:hover,
.theme-toggle:focus-visible {
  opacity: 1;
}

.theme-toggle:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 4px;
  border-radius: 4px;
}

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
