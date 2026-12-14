<script setup lang="ts">
import IconLogout from '~icons/ri/logout-box-r-line'
import { useAdminAuth } from '~/logics/admin-auth'

const route = useRoute()
const adminAuth = useAdminAuth()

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
</script>

<template>
  <div data-markdown-ignore class="admin-shell mx-auto w-full max-w-[var(--prose-max-width)] text-base mb-8 select-none animate-none! op100! font-sans text-[var(--fg)]">
    <div class="flex flex-wrap items-baseline justify-between gap-4">
      <nav aria-label="Admin navigation" class="section-nav flex flex-wrap items-baseline gap-x-5 gap-y-1 text-3xl font-normal">
        <NuxtLink
          v-for="item in navItems"
          :key="item.id"
          :to="item.to"
          :aria-current="activeTab === item.id ? 'page' : undefined"
          class="border-none! border-b-0! hover:border-b-0! no-underline! text-[var(--fg-deeper)] transition-opacity"
          :class="activeTab === item.id ? activeStyle : inactiveStyle"
        >
          {{ item.label }}
        </NuxtLink>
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
