<script setup lang="ts">
import type { WatchRecord, WatchType } from '../../watch/data'
import { watchData } from '../../watch/data'

const WATCH_TYPES: WatchType[] = ['movie', 'drama', 'anime']
const COL_WIDTH = 260
const STAGGER = 60
const COPIES = 3 // odd, so we can sit in the middle copy for symmetric scroll buffer

function shuffle(arr: any[], seed: number) {
  const result = [...arr]
  let s = seed
  for (let i = result.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) & 0x7FFFFFFF
    const j = s % (i + 1)
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

const source = computed<(WatchRecord & { type: WatchType })[]>(() => {
  return WATCH_TYPES
    .flatMap(t => watchData[t].map(m => ({ ...m, type: t })))
    .filter(m => m.poster)
})

const isClient = typeof window !== 'undefined'
const { width, height } = useWindowSize()
const w = computed(() => isClient ? width.value : 1920)
const h = computed(() => isClient ? height.value : 1080)

const colCount = computed(() => Math.max(2, Math.floor(w.value / COL_WIDTH)))
const colW = computed(() => w.value / colCount.value)
const rowH = computed(() => colW.value * 1.5)

// one period — must fit all posters and be an integer multiple of rowH
const itemsPerPeriod = computed(() => Math.ceil(source.value.length / colCount.value))
const pageH = computed(() => itemsPerPeriod.value * rowH.value)

function staggerFor(colIdx: number) {
  // on mobile (2 cols), stagger by half a poster height
  if (colCount.value === 2)
    return (colIdx % 2) * (rowH.value / 2)
  return (colIdx % 4) * STAGGER
}

const columns = computed(() => {
  if (!source.value.length)
    return []
  const shuffled = shuffle(source.value, 42)
  const totalSlots = itemsPerPeriod.value * colCount.value

  // distribute posters sequentially across slots (column-first), wrap the source
  const flat: (WatchRecord & { type: WatchType })[] = []
  for (let i = 0; i < totalSlots; i++)
    flat.push(shuffled[i % shuffled.length])

  // split into columns, each column has itemsPerPeriod items, then repeat COPIES times
  return Array.from({ length: colCount.value }, (_, colIdx) => {
    const base = flat.slice(
      colIdx * itemsPerPeriod.value,
      (colIdx + 1) * itemsPerPeriod.value,
    )
    const repeated: (WatchRecord & { type: WatchType })[] = []
    for (let c = 0; c < COPIES; c++)
      repeated.push(...base)
    return repeated
  })
})

// infinite scroll wrap
onMounted(() => {
  if (!isClient)
    return
  // start at the middle copy so user can scroll both directions
  window.scrollTo(0, pageH.value)
  document.documentElement.classList.add('hide-scrollbar')

  function onScroll() {
    const y = window.scrollY
    const period = pageH.value
    if (y >= period * 2) {
      window.scrollTo(0, y - period)
    }
    else if (y < period * 0.5) {
      window.scrollTo(0, y + period)
    }
  }

  window.addEventListener('scroll', onScroll, { passive: true })
  onBeforeUnmount(() => {
    window.removeEventListener('scroll', onScroll)
    document.documentElement.classList.remove('hide-scrollbar')
  })
})
</script>

<template>
  <div class="poster-wall-enter" :style="{ height: `${pageH * COPIES}px` }">
    <div
      class="flex absolute inset-x-0 top-0"
      :style="{ height: `${pageH * COPIES}px`, overflow: 'hidden' }"
    >
      <div
        v-for="(col, colIdx) in columns"
        :key="colIdx"
        :style="{
          width: `${colW}px`,
          flexShrink: 0,
          marginTop: `-${staggerFor(colIdx)}px`,
        }"
      >
        <div
          v-for="(item, i) in col"
          :key="i"
          :style="{
            width: `${colW}px`,
            height: `${rowH}px`,
          }"
        >
          <img
            :src="item.poster"
            :alt="item.name"
            :title="item.name"
            decoding="async"
            style="width: 100%; height: 100%; object-fit: cover; display: block;"
          >
        </div>
      </div>
    </div>
  </div>

  <!-- gray tint only during load -->
  <div class="load-tint fixed inset-0 z-20 pointer-events-none" />

  <!-- top gradient for navbar contrast -->
  <div
    class="fixed inset-x-0 top-0 h-40 z-30 pointer-events-none"
    style="background: linear-gradient(to bottom, black 0%, rgba(0,0,0,0.85) 30%, rgba(0,0,0,0.4) 70%, transparent 100%);"
  />
</template>

<style>
.watch-main {
  margin-top: -6rem;
}

.hide-scrollbar {
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.hide-scrollbar::-webkit-scrollbar {
  display: none;
}

.poster-wall-enter {
  position: relative;
  animation: wall-reveal 1.2s ease-out both;
}

@keyframes wall-reveal {
  from {
    filter: blur(24px);
    opacity: 0;
  }
  to {
    filter: blur(0);
    opacity: 1;
  }
}

.load-tint {
  background: rgba(0, 0, 0, 0.5);
  animation: tint-fade 1.2s ease-out both;
}

@keyframes tint-fade {
  from { opacity: 1; }
  to { opacity: 0; }
}
</style>
