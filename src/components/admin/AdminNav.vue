<script setup lang="ts">
import type { CSSProperties } from 'vue'
import IconLogout from '~icons/ri/logout-box-r-line'
import { useAdminAuth } from '~/logics/admin-auth'

const route = useRoute()
const adminAuth = useAdminAuth()
const navRef = ref<HTMLElement | null>(null)
const indicatorLeft = shallowRef(0)
const indicatorWidth = shallowRef(0)
const indicatorVisible = shallowRef(false)
const indicatorAnimated = shallowRef(false)
let resizeObserver: ResizeObserver | null = null

const navItems = [
  { id: 'photos', label: 'Photos', to: '/admin/photos' },
  { id: 'upload', label: 'Upload', to: '/admin/photos/upload' },
] as const

const activeTab = computed<'photos' | 'upload'>(() => {
  const normalized = route.path.replace(/\/+$/, '') || '/'
  return normalized === '/admin/photos/upload' ? 'upload' : 'photos'
})

const displayName = computed(() =>
  adminAuth.user?.name || adminAuth.user?.preferredUsername || adminAuth.user?.email || '',
)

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

onMounted(() => {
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

watch(activeTab, () => {
  updateIndicator()
}, { flush: 'post' })
</script>

<template>
  <div data-markdown-ignore class="admin-shell mx-auto w-full max-w-[var(--prose-max-width)] text-base mb-8 select-none animate-none! op100! font-sans text-[var(--fg)]">
    <div class="flex flex-wrap items-center justify-between gap-4">
      <nav ref="navRef" aria-label="Admin navigation" class="section-nav relative min-w-0 flex flex-nowrap items-baseline gap-x-5 overflow-x-auto overflow-y-hidden pb-1.5 text-3xl font-normal">
        <NuxtLink
          v-for="item in navItems"
          :key="item.id"
          :to="item.to"
          :aria-current="activeTab === item.id ? 'page' : undefined"
          class="shrink-0 whitespace-nowrap border-none! border-b-0! hover:border-b-0! no-underline! text-[var(--fg-deeper)] transition-opacity duration-200"
          :class="activeTab === item.id ? activeStyle : inactiveStyle"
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

      <ClientOnly>
        <div
          v-if="adminAuth.authenticated"
          class="inline-flex items-center gap-3 text-xs font-sans text-zinc-500 dark:text-zinc-400"
        >
          <span v-if="displayName" class="truncate max-w-44">{{ displayName }}</span>
          <button
            type="button"
            class="inline-flex items-center gap-1 border-0 bg-transparent p-0 font-sans text-xs text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer transition-colors"
            @click="adminAuth.logout()"
          >
            <IconLogout class="inline-block w-[1.1em] h-[1.1em]" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      </ClientOnly>
    </div>
  </div>
</template>

<style scoped>
.section-nav {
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
