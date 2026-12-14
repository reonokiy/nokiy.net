<script setup lang="ts">
import { useRoute } from 'vue-router'
import IconRss from '~icons/ri/rss-line'

const route = useRoute()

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

const rssHref = computed(() => {
  if (isActive('/posts'))
    return '/feed.xml'
  if (isActive('/notes'))
    return '/notes/feed.xml'
  return undefined
})

const inactiveStyle = 'opacity-20 hover:opacity-50'
const activeStyle = 'opacity-100'
</script>

<template>
  <div class="prose m-auto mb-8 select-none animate-none! op100!">
    <div class="mb-0 flex flex-wrap items-baseline justify-between gap-4">
      <nav aria-label="Section navigation" class="section-nav flex flex-wrap items-baseline gap-x-5 gap-y-1 text-3xl">
        <NuxtLink
          v-for="item in navItems"
          :key="item.to"
          :to="item.to"
          :aria-current="isActive(item.to) ? 'page' : undefined"
          class="border-none! border-b-0! hover:border-b-0! no-underline! text-[var(--fg-deeper)] transition-opacity"
          :class="isActive(item.to) ? activeStyle : inactiveStyle"
        >
          {{ item.label }}
        </NuxtLink>
      </nav>

      <a
        v-if="rssHref"
        :href="rssHref"
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex items-center gap-1 text-sm op45 hover:op90 text-inherit no-underline! border-b-0! transition-opacity"
      >
        <IconRss class="inline-block w-[1.1em] h-[1.1em]" aria-hidden="true" />
        <span>RSS</span>
      </a>
    </div>
  </div>
</template>
