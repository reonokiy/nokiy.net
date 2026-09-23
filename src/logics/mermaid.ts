import type { MermaidConfig } from 'mermaid'

export type MermaidThemeMode = 'light' | 'dark'

type MermaidModule = Awaited<typeof import('mermaid/dist/mermaid.esm.mjs')>['default']

const lightThemeVariables = {
  actorBkg: '#eef3f4',
  actorBorder: '#31515a',
  actorTextColor: '#17242a',
  background: '#ffffff',
  cScale0: '#eaf3f3',
  cScale1: '#e8f1f5',
  cScale2: '#eef3f4',
  cScale3: '#f3f7f9',
  cScale4: '#edf4f6',
  cScale5: '#eef6f6',
  cScale6: '#f2f6f2',
  cScale7: '#f4f7f8',
  clusterBkg: '#f8fbfb',
  clusterBorder: '#c7d2d6',
  darkMode: false,
  defaultLinkColor: '#46616b',
  edgeLabelBackground: '#ffffff',
  labelBoxBkgColor: '#ffffff',
  labelTextColor: '#17242a',
  lineColor: '#46616b',
  mainBkg: '#ffffff',
  primaryBorderColor: '#31515a',
  primaryColor: '#eef3f4',
  primaryTextColor: '#17242a',
  secondBkg: '#f7fafb',
  secondaryBorderColor: '#4e7a79',
  secondaryColor: '#edf4f6',
  secondaryTextColor: '#17242a',
  signalColor: '#46616b',
  signalTextColor: '#17242a',
  tertiaryBorderColor: '#95aab0',
  tertiaryColor: '#f4f7f8',
  tertiaryTextColor: '#22343a',
  textColor: '#40545b',
  titleColor: '#17242a',
}

const darkThemeVariables = {
  actorBkg: '#112127',
  actorBorder: '#7db5b4',
  actorTextColor: '#edf4f3',
  background: '#050505',
  cScale0: '#16333a',
  cScale1: '#1d3b38',
  cScale2: '#24304a',
  cScale3: '#3d2818',
  cScale4: '#2b2d44',
  cScale5: '#18302c',
  cScale6: '#2c273f',
  cScale7: '#29363d',
  clusterBkg: '#0b1012',
  clusterBorder: '#355056',
  darkMode: true,
  defaultLinkColor: '#82b4b3',
  edgeLabelBackground: '#091012',
  labelBoxBkgColor: '#091012',
  labelTextColor: '#edf4f3',
  lineColor: '#82b4b3',
  mainBkg: '#090d0f',
  primaryBorderColor: '#7db5b4',
  primaryColor: '#112127',
  primaryTextColor: '#edf4f3',
  secondBkg: '#0e1517',
  secondaryBorderColor: '#92c7c6',
  secondaryColor: '#14282c',
  secondaryTextColor: '#edf4f3',
  signalColor: '#82b4b3',
  signalTextColor: '#edf4f3',
  tertiaryBorderColor: '#4b666b',
  tertiaryColor: '#0d1315',
  tertiaryTextColor: '#d7e3e2',
  textColor: '#c4d2d1',
  titleColor: '#f5f8f8',
}

let clientMermaidPromise: Promise<MermaidModule> | undefined
let renderId = 0

export function getMermaidConfig(mode: MermaidThemeMode): MermaidConfig {
  return {
    htmlLabels: false,
    flowchart: {
      curve: 'basis',
      htmlLabels: false,
      useMaxWidth: true,
    },
    fontFamily: 'Inter, "Noto Sans SC", sans-serif',
    securityLevel: 'strict' as const,
    sequence: {
      useMaxWidth: true,
    },
    startOnLoad: false,
    theme: 'base' as const,
    themeVariables: mode === 'dark' ? darkThemeVariables : lightThemeVariables,
  }
}

export async function renderMermaidPair(code: string) {
  const mermaid = await loadClientMermaid()

  const light = await renderSvg(mermaid, code, 'light')
  const dark = await renderSvg(mermaid, code, 'dark')

  return { dark, light }
}

async function loadClientMermaid() {
  clientMermaidPromise ??= import('mermaid/dist/mermaid.esm.mjs').then(mod => mod.default)
  return clientMermaidPromise
}

async function renderSvg(mermaid: MermaidModule, code: string, mode: MermaidThemeMode) {
  mermaid.initialize(getMermaidConfig(mode))
  const { svg } = await mermaid.render(nextRenderId(), code)
  return svg
}

function nextRenderId() {
  renderId += 1
  return `mermaid-${renderId}`
}
