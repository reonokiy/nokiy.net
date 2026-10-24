<script setup lang="ts">
import diagrams from 'virtual:mermaid-diagrams'

const props = defineProps<{
  code: string
}>()

const source = computed(() => decodeURIComponent(props.code))
const svg = shallowRef(diagrams[source.value] ?? '')
const error = shallowRef<string>()
const isRendering = shallowRef(false)

async function renderOnClient() {
  if (import.meta.env.SSR)
    return
  isRendering.value = true
  error.value = undefined

  try {
    const { renderMermaidSvg } = await import('~/logics/mermaid')
    svg.value = renderMermaidSvg(source.value)
  }
  catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
  finally {
    isRendering.value = false
  }
}

onMounted(() => {
  if (!svg.value)
    void renderOnClient()
})

watch(source, () => {
  if (!import.meta.env.SSR)
    void renderOnClient()
})
</script>

<template>
  <figure class="mermaid-figure" :data-mermaid="code" :class="{ 'is-rendering': isRendering, 'has-error': !!error }">
    <div v-if="svg" class="mermaid-render" v-html="svg" />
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
