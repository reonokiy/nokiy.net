<script setup lang="ts">
import { renderMermaidPair } from '~/logics/mermaid'

const props = defineProps<{
  code: string
}>()

const source = computed(() => decodeURIComponent(props.code))
const lightSvg = shallowRef('')
const darkSvg = shallowRef('')
const error = shallowRef<string>()
const isRendering = shallowRef(false)
const hasPrerenderedSvg = computed(() => !!lightSvg.value && !!darkSvg.value)

async function renderOnClient() {
  isRendering.value = true
  error.value = undefined

  try {
    const rendered = await renderMermaidPair(source.value)
    lightSvg.value = rendered.light
    darkSvg.value = rendered.dark
  }
  catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
  finally {
    isRendering.value = false
  }
}

onMounted(() => {
  if (!hasPrerenderedSvg.value)
    void renderOnClient()
})

if (import.meta.env.SSR) {
  onServerPrefetch(async () => {
    try {
      const { renderMermaidPairOnServer } = await import('~/logics/mermaid.server')
      const rendered = await renderMermaidPairOnServer(source.value)
      lightSvg.value = rendered.light
      darkSvg.value = rendered.dark
    }
    catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    }
  })
}

watch(source, () => {
  if (!import.meta.env.SSR)
    void renderOnClient()
})
</script>

<template>
  <figure class="mermaid-figure" :class="{ 'is-rendering': isRendering, 'has-error': !!error }">
    <div v-if="hasPrerenderedSvg" class="mermaid-render">
      <div class="mermaid-variant mermaid-variant-light" v-html="lightSvg" />
      <div class="mermaid-variant mermaid-variant-dark" v-html="darkSvg" />
    </div>
    <div v-else-if="!error" class="mermaid-loading" aria-hidden="true" />
    <div v-else class="mermaid-error-panel">
      <div class="mermaid-error-title">
        Mermaid render error
      </div>
      <pre class="mermaid-source"><code>{{ source }}</code></pre>
    </div>
    <figcaption v-if="error" class="mermaid-error-message">
      {{ error }}
    </figcaption>
  </figure>
</template>
