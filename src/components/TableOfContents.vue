<script setup lang="ts">
import type { Ref } from 'vue'

interface Link { id: string, text: string, depth: number, children?: Link[] }
const links = inject<Ref<Link[]>>('page-toc', ref([]))
function flatten(items: Link[]): Link[] {
  return items.flatMap(item => [item, ...flatten(item.children || [])])
}
</script>

<template>
  <nav class="table-of-contents" aria-label="Table of contents" data-markdown-ignore>
    <div class="table-of-contents-anchor">
      <div class="i-ri-menu-2-fill" />
    </div>
    <ul>
      <li v-for="link in flatten(links)" :key="link.id" :style="{ paddingLeft: `${Math.max(0, link.depth - 2)}em` }">
        <a :href="`#${link.id}`">{{ link.text }}</a>
      </li>
    </ul>
  </nav>
</template>
