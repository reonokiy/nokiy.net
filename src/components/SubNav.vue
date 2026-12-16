<script setup lang="ts">
import { useRoute } from 'vue-router'

const route = useRoute()
const navRef = ref<HTMLElement | null>(null)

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
})

watch(normalizedPath, async () => {
  await nextTick()
  scrollActiveIntoView()
})
</script>

<template>
  <div class="prose m-auto mb-8 select-none animate-none! op100!">
    <nav
      ref="navRef"
      aria-label="Section navigation"
      class="section-nav flex flex-nowrap items-baseline gap-x-5 overflow-x-auto overflow-y-hidden text-3xl"
    >
      <NuxtLink
        v-for="item in navItems"
        :key="item.to"
        :to="item.to"
        :aria-current="isActive(item.to) ? 'page' : undefined"
        class="shrink-0 whitespace-nowrap border-none! border-b-0! hover:border-b-0! no-underline! text-[var(--fg-deeper)] transition-opacity"
        :class="isActive(item.to) ? activeStyle : inactiveStyle"
      >
        {{ item.label }}
      </NuxtLink>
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
</style>
