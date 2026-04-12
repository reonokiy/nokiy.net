<script setup lang="ts">
import type { WatchRecord, WatchType } from '../../watch/data'
import { watchData } from '../../watch/data'

const WATCH_TYPES: WatchType[] = ['movie', 'drama', 'anime']
const COL_WIDTH = 260
const SPEEDS = [50, 65, 45, 58, 48, 62, 42, 55, 68, 46]

const source = computed<(WatchRecord & { type: WatchType })[]>(() => {
  return WATCH_TYPES.flatMap(t => watchData[t].map(m => ({ ...m, type: t }))).filter(m => m.poster)
})

const { width, height } = useWindowSize()

const isClient = typeof window !== 'undefined'
const w = computed(() => isClient ? width.value : 1920)
const h = computed(() => isClient ? height.value : 1080)

const colCount = computed(() => Math.round(w.value / COL_WIDTH) || 1)
const actualColWidth = computed(() => w.value / colCount.value)
const rowHeight = computed(() => actualColWidth.value * 1.5)
const itemsPerCol = computed(() => Math.ceil(h.value / rowHeight.value) + 2)
const colHeight = computed(() => itemsPerCol.value * rowHeight.value * 2)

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

const columns = computed(() => {
  if (!source.value.length)
    return []
  const src = source.value
  return Array.from({ length: colCount.value }, (_, colIdx) => {
    const needed = itemsPerCol.value
    const items: (WatchRecord & { type: WatchType })[] = []
    let round = 0
    while (items.length < needed) {
      items.push(...shuffle(src, colIdx * 31 + round * 97 + 13))
      round++
    }
    const segment = items.slice(0, needed)
    return [...segment, ...segment]
  })
})

</script>

<template>
  <div class="poster-wall-enter fixed inset-0 -z-1 overflow-hidden flex">
    <div
      v-for="(col, colIdx) in columns"
      :key="colIdx"
      :class="colIdx % 2 === 0 ? 'col-up' : 'col-down'"
      :style="{
        width: `${actualColWidth}px`,
        height: `${colHeight}px`,
        animationDuration: `${SPEEDS[colIdx % SPEEDS.length]}s`,
        flexShrink: 0,
      }"
    >
      <div
        v-for="(item, i) in col"
        :key="i"
        :style="{ width: `${actualColWidth}px`, height: `${rowHeight}px` }"
      >
        <img
          :src="item.poster"
          :alt="item.name"
          style="width: 100%; height: 100%; object-fit: cover; display: block;"
        >
      </div>
    </div>
  </div>

  <div
    class="fixed inset-x-0 top-0 h-40 z-30 pointer-events-none"
    style="
      background: linear-gradient(to bottom, black 0%, rgba(0,0,0,0.6) 50%, transparent 100%);
      -webkit-mask-image: linear-gradient(to bottom, black 0%, black 50%, transparent 100%);
      mask-image: linear-gradient(to bottom, black 0%, black 50%, transparent 100%);
      backdrop-filter: blur(16px);
    "
  />

</template>

<style>
.col-up,
.col-down {
  animation-timing-function: linear;
  animation-iteration-count: infinite;
}

.col-up {
  animation-name: col-scroll-up;
}

.col-down {
  animation-name: col-scroll-down;
}

@keyframes col-scroll-up {
  from { transform: translateY(0); }
  to { transform: translateY(-50%); }
}

@keyframes col-scroll-down {
  from { transform: translateY(-50%); }
  to { transform: translateY(0); }
}

.poster-wall-enter {
  animation: wall-reveal 1.5s ease-out both;
}

@keyframes wall-reveal {
  from {
    filter: blur(20px);
    opacity: 0;
  }
  to {
    filter: blur(0);
    opacity: 1;
  }
}
</style>
