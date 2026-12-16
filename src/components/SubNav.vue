<script setup lang="ts">
import type { CSSProperties } from 'vue'
import { useRoute } from 'vue-router'

const route = useRoute()
const navRef = ref<HTMLElement | null>(null)
const indicatorLeft = shallowRef(0)
const indicatorWidth = shallowRef(0)
const indicatorVisible = shallowRef(false)
const indicatorAnimated = shallowRef(false)
let resizeObserver: ResizeObserver | null = null

const navItems = [
  { label: 'All', to: '/' },
  { label: 'Posts', to: '/posts' },
  { label: 'Notes', to: '/notes' },
  { label: 'Photos', to: '/photos' },
]

const normalizedPath = computed(() => route.path.replace(/\/+$/, '') || '/')

function isActive(to: string): boolean {
  return normalizedPath.value === to
}

const inactiveStyle = 'opacity-20 hover:opacity-50'
const activeStyle = 'opacity-100'

const indicatorStyle = computed<CSSProperties>(() => ({
  width: `${indicatorWidth.value}px`,
  transform: `translate3d(${indicatorLeft.value}px, 0, 0)`,
  opacity: indicatorVisible.value ? 1 : 0,
}))

function updateIndicator() {
  const nav = navRef.value
  if (!nav)
    return
  const active = nav.querySelector<HTMLElement>('[aria-current="page"]')
  if (!active || active.offsetWidth <= 0) {
    indicatorVisible.value = false
    return
  }
  indicatorLeft.value = active.offsetLeft
  indicatorWidth.value = active.offsetWidth
  indicatorVisible.value = true
}

function scrollActiveIntoView() {
  const nav = navRef.value
  if (!nav || nav.scrollWidth <= nav.clientWidth)
    return
  const active = nav.querySelector<HTMLElement>('[aria-current="page"]')
  if (!active)
    return
  const navRect = nav.getBoundingClientRect()
  const activeRect = active.getBoundingClientRect()
  if (activeRect.right > navRect.right)
    nav.scrollLeft += activeRect.right - navRect.right
  else if (activeRect.left < navRect.left)
    nav.scrollLeft -= navRect.left - activeRect.left
}

onMounted(() => {
  scrollActiveIntoView()
  updateIndicator()
  requestAnimationFrame(() => {
    indicatorAnimated.value = true
  })
  if (typeof ResizeObserver !== 'undefined' && navRef.value) {
    resizeObserver = new ResizeObserver(() => {
      updateIndicator()
    })
    resizeObserver.observe(navRef.value)
  }
  void document.fonts?.ready.then(() => {
    updateIndicator()
  })
})

onUnmounted(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
})

watch(normalizedPath, () => {
  scrollActiveIntoView()
  updateIndicator()
}, { flush: 'post' })
</script>

<template>
  <div class="prose m-auto mb-8 select-none animate-none! op100!">
    <nav
      ref="navRef"
      aria-label="Section navigation"
      class="section-nav relative flex flex-nowrap items-baseline gap-x-5 overflow-x-auto overflow-y-hidden pb-1.5 text-3xl"
    >
      <NuxtLink
        v-for="item in navItems"
        :key="item.to"
        :to="item.to"
        :aria-current="isActive(item.to) ? 'page' : undefined"
        class="shrink-0 whitespace-nowrap border-none! border-b-0! hover:border-b-0! no-underline! text-[var(--fg-deeper)] transition-opacity duration-200"
        :class="isActive(item.to) ? activeStyle : inactiveStyle"
      >
        {{ item.label }}
      </NuxtLink>
      <span
        aria-hidden="true"
        class="vt-tab-indicator pointer-events-none absolute bottom-0 left-0 h-[1.5px] rounded-full bg-[var(--fg-deeper)]"
        :class="indicatorAnimated ? 'tab-indicator-animated' : ''"
        :style="indicatorStyle"
      />
    </nav>
  </div>
</template>

<style scoped>
.section-nav {
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  -ms-overflow-style: none;
  -webkit-overflow-scrolling: touch;
}

.section-nav::-webkit-scrollbar {
  display: none;
}

.tab-indicator-animated {
  transition:
    transform 0.32s var(--ease-spring),
    width 0.32s var(--ease-spring),
    opacity 0.2s ease;
}

@media (prefers-reduced-motion: reduce) {
  .tab-indicator-animated {
    transition: none;
  }
}
</style>
