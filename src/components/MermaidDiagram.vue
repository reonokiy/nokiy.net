<script setup lang="ts">
import { isDark } from '~/logics'

const props = defineProps<{
  code: string
}>()

const graph = ref<HTMLDivElement>()
const renderedSvg = ref('')
const error = ref<string>()
const isRendering = ref(true)
const source = computed(() => decodeURIComponent(props.code))

let mermaidModule: Awaited<typeof import('mermaid/dist/mermaid.esm.mjs')>['default'] | undefined
let renderToken = 0

const lightThemeVariables = {
  darkMode: false,
  background: '#ffffff',
  primaryColor: '#eef3f4',
  primaryTextColor: '#17242a',
  primaryBorderColor: '#31515a',
  secondaryColor: '#edf4f6',
  secondaryTextColor: '#17242a',
  secondaryBorderColor: '#4e7a79',
  tertiaryColor: '#f4f7f8',
  tertiaryTextColor: '#22343a',
  tertiaryBorderColor: '#95aab0',
  mainBkg: '#ffffff',
  secondBkg: '#f7fafb',
  clusterBkg: '#f8fbfb',
  clusterBorder: '#c7d2d6',
  defaultLinkColor: '#46616b',
  lineColor: '#46616b',
  edgeLabelBackground: '#ffffff',
  labelBoxBkgColor: '#ffffff',
  labelTextColor: '#17242a',
  textColor: '#40545b',
  titleColor: '#17242a',
  actorBkg: '#eef3f4',
  actorBorder: '#31515a',
  actorTextColor: '#17242a',
  signalColor: '#46616b',
  signalTextColor: '#17242a',
  cScale0: '#eaf3f3',
  cScale1: '#e8f1f5',
  cScale2: '#eef3f4',
  cScale3: '#f3f7f9',
  cScale4: '#edf4f6',
  cScale5: '#eef6f6',
  cScale6: '#f2f6f2',
  cScale7: '#f4f7f8',
}

const darkThemeVariables = {
  darkMode: true,
  background: '#050505',
  primaryColor: '#112127',
  primaryTextColor: '#edf4f3',
  primaryBorderColor: '#7db5b4',
  secondaryColor: '#14282c',
  secondaryTextColor: '#edf4f3',
  secondaryBorderColor: '#92c7c6',
  tertiaryColor: '#0d1315',
  tertiaryTextColor: '#d7e3e2',
  tertiaryBorderColor: '#4b666b',
  mainBkg: '#090d0f',
  secondBkg: '#0e1517',
  clusterBkg: '#0b1012',
  clusterBorder: '#355056',
  defaultLinkColor: '#82b4b3',
  lineColor: '#82b4b3',
  edgeLabelBackground: '#091012',
  labelBoxBkgColor: '#091012',
  labelTextColor: '#edf4f3',
  textColor: '#c4d2d1',
  titleColor: '#f5f8f8',
  actorBkg: '#112127',
  actorBorder: '#7db5b4',
  actorTextColor: '#edf4f3',
  signalColor: '#82b4b3',
  signalTextColor: '#edf4f3',
  cScale0: '#16333a',
  cScale1: '#1d3b38',
  cScale2: '#24304a',
  cScale3: '#3d2818',
  cScale4: '#2b2d44',
  cScale5: '#18302c',
  cScale6: '#2c273f',
  cScale7: '#29363d',
}

function getConfig(dark: boolean) {
  return {
    startOnLoad: false,
    securityLevel: 'strict' as const,
    theme: 'base' as const,
    fontFamily: 'Inter, "Noto Sans SC", sans-serif',
    flowchart: {
      htmlLabels: false,
      curve: 'basis',
      useMaxWidth: true,
    },
    sequence: {
      useMaxWidth: true,
    },
    themeVariables: dark ? darkThemeVariables : lightThemeVariables,
  }
}

async function renderDiagram() {
  const currentToken = ++renderToken
  isRendering.value = true
  error.value = undefined
  renderedSvg.value = ''

  try {
    mermaidModule ??= (await import('mermaid/dist/mermaid.esm.mjs')).default
    mermaidModule.initialize(getConfig(isDark.value))

    const { svg, bindFunctions } = await mermaidModule.render(
      `mermaid-${currentToken}-${Math.random().toString(36).slice(2, 8)}`,
      source.value,
    )

    if (currentToken !== renderToken)
      return

    renderedSvg.value = svg
    await nextTick()

    if (currentToken !== renderToken || !graph.value)
      return

    bindFunctions?.(graph.value)
  }
  catch (err) {
    if (currentToken !== renderToken)
      return

    error.value = err instanceof Error ? err.message : String(err)
  }
  finally {
    if (currentToken === renderToken)
      isRendering.value = false
  }
}

onMounted(() => {
  void renderDiagram()
})

watch([source, isDark], () => {
  void renderDiagram()
})
</script>

<template>
  <figure class="mermaid-figure" :class="{ 'is-rendering': isRendering, 'has-error': !!error }">
    <ClientOnly>
      <div v-if="renderedSvg" ref="graph" class="mermaid-render" v-html="renderedSvg" />
      <div v-else-if="!error" class="mermaid-loading" aria-hidden="true" />
      <div v-else class="mermaid-error-panel">
        <div class="mermaid-error-title">
          Mermaid render error
        </div>
        <pre class="mermaid-source"><code>{{ source }}</code></pre>
      </div>
      <template #fallback>
        <pre class="mermaid-source"><code>{{ source }}</code></pre>
      </template>
    </ClientOnly>
    <figcaption v-if="error" class="mermaid-error-message">
      {{ error }}
    </figcaption>
  </figure>
</template>
