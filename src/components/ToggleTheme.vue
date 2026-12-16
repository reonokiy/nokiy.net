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
    <span class="theme-icon-stack">
      <IconSun class="theme-icon theme-sun" aria-hidden="true" />
      <IconMoon class="theme-icon theme-moon" aria-hidden="true" />
    </span>
  </button>
</template>

<style>
.theme-toggle {
  cursor: pointer;
  background: transparent;
  border: 0;
  padding: 0;
  color: inherit;
  transition:
    opacity 0.2s ease,
    transform 0.24s var(--ease-spring);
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

.theme-toggle:active {
  transform: scale(0.86);
}

.theme-toggle:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 4px;
  border-radius: 4px;
}

.theme-toggle .theme-icon-stack {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.2em;
  height: 1.2em;
}

.theme-toggle .theme-icon {
  position: absolute;
  inset: 0;
  width: 1.2em;
  height: 1.2em;
  transition:
    opacity 0.26s var(--ease-out-expo),
    transform 0.34s var(--ease-spring),
    visibility 0s linear 0.26s;
}

.theme-toggle .theme-sun {
  opacity: 1;
  visibility: visible;
  transform: rotate(0deg) scale(1);
  transition:
    opacity 0.26s var(--ease-out-expo),
    transform 0.34s var(--ease-spring),
    visibility 0s;
}

.theme-toggle:hover .theme-sun {
  transform: rotate(18deg) scale(1);
}

.theme-toggle .theme-moon {
  opacity: 0;
  visibility: hidden;
  transform: rotate(-75deg) scale(0.5);
}

html.dark .theme-toggle .theme-sun {
  opacity: 0;
  visibility: hidden;
  transform: rotate(75deg) scale(0.5);
  transition:
    opacity 0.26s var(--ease-out-expo),
    transform 0.34s var(--ease-spring),
    visibility 0s linear 0.26s;
}

html.dark .theme-toggle .theme-moon {
  opacity: 1;
  visibility: visible;
  transform: rotate(0deg) scale(1);
  transition:
    opacity 0.26s var(--ease-out-expo),
    transform 0.34s var(--ease-spring),
    visibility 0s;
}

html.dark .theme-toggle:hover .theme-moon {
  transform: rotate(-14deg) scale(1);
}

@media (prefers-reduced-motion: reduce) {
  .theme-toggle,
  .theme-toggle .theme-icon,
  .theme-toggle .theme-sun,
  .theme-toggle .theme-moon,
  html.dark .theme-toggle .theme-sun,
  html.dark .theme-toggle .theme-moon,
  .theme-toggle:hover .theme-sun,
  html.dark .theme-toggle:hover .theme-moon {
    transition: none;
    transform: none;
  }
}
</style>
