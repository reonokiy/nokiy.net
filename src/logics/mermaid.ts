type MermaidThemeMode = 'light' | 'dark'

interface BoundingBox {
  height: number
  width: number
  x: number
  y: number
}

type MermaidModule = Awaited<typeof import('mermaid')>['default']

interface ServerEnvironment {
  dom: import('jsdom').JSDOM
  mermaid: MermaidModule
}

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

const serverGlobalKeys = [
  'window',
  'document',
  'navigator',
  'Element',
  'HTMLElement',
  'SVGElement',
  'SVGGraphicsElement',
  'Node',
  'DOMParser',
  'XMLSerializer',
  'CSSStyleSheet',
  'DOMRect',
  'getComputedStyle',
] as const

let clientMermaidPromise: Promise<MermaidModule> | undefined
let serverEnvironmentPromise: Promise<ServerEnvironment> | undefined
let serverRenderQueue = Promise.resolve()
let renderId = 0

export function getMermaidConfig(mode: MermaidThemeMode) {
  return {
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

export async function renderMermaidSvg(code: string, mode: MermaidThemeMode) {
  if (isServerEnvironment())
    return renderMermaidSvgOnServer(code, mode)

  const mermaid = await loadClientMermaid()
  mermaid.initialize(getMermaidConfig(mode))
  const { svg } = await mermaid.render(nextRenderId(), code)
  return svg
}

export async function renderMermaidPair(code: string) {
  const [light, dark] = await Promise.all([
    renderMermaidSvg(code, 'light'),
    renderMermaidSvg(code, 'dark'),
  ])

  return { dark, light }
}

async function loadClientMermaid() {
  clientMermaidPromise ??= import('mermaid/dist/mermaid.esm.mjs').then(mod => mod.default)
  return clientMermaidPromise
}

async function renderMermaidSvgOnServer(code: string, mode: MermaidThemeMode) {
  const task = serverRenderQueue.then(async () => {
    const environment = await getServerEnvironment()
    const restoreGlobals = applyServerGlobals(environment.dom.window)

    try {
      environment.dom.window.document.body.innerHTML = ''
      environment.mermaid.initialize(getMermaidConfig(mode))
      const { svg } = await environment.mermaid.render(nextRenderId(), code)
      environment.dom.window.document.body.innerHTML = ''
      return svg
    }
    finally {
      restoreGlobals()
    }
  })

  serverRenderQueue = task.then(() => undefined, () => undefined)
  return task
}

async function getServerEnvironment() {
  serverEnvironmentPromise ??= createServerEnvironment()
  return serverEnvironmentPromise
}

async function createServerEnvironment(): Promise<ServerEnvironment> {
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    pretendToBeVisual: true,
  })

  installSvgPolyfills(dom.window)

  const restoreGlobals = applyServerGlobals(dom.window)
  try {
    const mermaid = (await import('mermaid')).default
    return { dom, mermaid }
  }
  finally {
    restoreGlobals()
  }
}

function applyServerGlobals(window: Window & typeof globalThis) {
  const previous = new Map<string, PropertyDescriptor | undefined>()

  for (const key of serverGlobalKeys) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: window[key],
      writable: true,
    })
  }

  return () => {
    for (const key of serverGlobalKeys) {
      const descriptor = previous.get(key)
      if (descriptor)
        Object.defineProperty(globalThis, key, descriptor)
      else
        delete globalThis[key]
    }
  }
}

function installSvgPolyfills(window: Window & typeof globalThis) {
  const prototypes = [
    window.SVGElement?.prototype,
    window.SVGGraphicsElement?.prototype,
  ].filter(Boolean) as Array<SVGElement & {
    getBBox?: () => BoundingBox
    getComputedTextLength?: () => number
  }>

  for (const prototype of prototypes) {
    if (!prototype.getBBox) {
      prototype.getBBox = function getBBox() {
        return measureSvgElement(this as unknown as SVGElement)
      }
    }

    if (!prototype.getComputedTextLength) {
      prototype.getComputedTextLength = function getComputedTextLength() {
        const box = measureSvgElement(this as unknown as SVGElement)
        return box.width
      }
    }
  }
}

function measureSvgElement(element: SVGElement): BoundingBox {
  const tag = element.tagName.toLowerCase()

  if (tag === 'text' || tag === 'tspan')
    return measureTextElement(element)

  if (tag === 'rect' || tag === 'foreignobject' || tag === 'image') {
    return {
      height: readLength(element, 'height'),
      width: readLength(element, 'width'),
      x: readLength(element, 'x'),
      y: readLength(element, 'y'),
    }
  }

  if (tag === 'circle') {
    const radius = readLength(element, 'r')
    const cx = readLength(element, 'cx')
    const cy = readLength(element, 'cy')
    return {
      height: radius * 2,
      width: radius * 2,
      x: cx - radius,
      y: cy - radius,
    }
  }

  if (tag === 'ellipse') {
    const rx = readLength(element, 'rx')
    const ry = readLength(element, 'ry')
    const cx = readLength(element, 'cx')
    const cy = readLength(element, 'cy')
    return {
      height: ry * 2,
      width: rx * 2,
      x: cx - rx,
      y: cy - ry,
    }
  }

  if (tag === 'line') {
    const x1 = readLength(element, 'x1')
    const x2 = readLength(element, 'x2')
    const y1 = readLength(element, 'y1')
    const y2 = readLength(element, 'y2')
    return {
      height: Math.abs(y2 - y1),
      width: Math.abs(x2 - x1),
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
    }
  }

  if (tag === 'polygon' || tag === 'polyline')
    return measurePointsElement(element.getAttribute('points'))

  if (tag === 'path')
    return measurePathElement(element.getAttribute('d'))

  return measureChildElements(element)
}

function measureTextElement(element: SVGElement): BoundingBox {
  const fontSize = resolveFontSize(element)
  const lineHeight = fontSize * 1.2
  const lines = normalizeTextLines(element.textContent)
  const width = Math.max(...lines.map(line => line.length), 0) * fontSize * 0.62
  const x = readLength(element, 'x')
  const y = readLength(element, 'y')
  const height = Math.max(lines.length, 1) * lineHeight

  return {
    height,
    width,
    x,
    y: y - fontSize,
  }
}

function measureChildElements(element: SVGElement): BoundingBox {
  const boxes = Array.from(element.children)
    .filter((child): child is SVGElement => child instanceof element.ownerDocument.defaultView!.SVGElement)
    .map(child => measureSvgElement(child))
    .filter(box => box.width || box.height)

  if (!boxes.length) {
    return {
      height: 0,
      width: 0,
      x: 0,
      y: 0,
    }
  }

  const minX = Math.min(...boxes.map(box => box.x))
  const minY = Math.min(...boxes.map(box => box.y))
  const maxX = Math.max(...boxes.map(box => box.x + box.width))
  const maxY = Math.max(...boxes.map(box => box.y + box.height))

  return {
    height: maxY - minY,
    width: maxX - minX,
    x: minX,
    y: minY,
  }
}

function measurePointsElement(points: string | null): BoundingBox {
  const pairs = (points ?? '')
    .trim()
    .split(/\s+/)
    .map((point) => {
      const [x, y] = point.split(',').map(value => Number.parseFloat(value))
      return [x, y] as const
    })
    .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))

  if (!pairs.length) {
    return {
      height: 0,
      width: 0,
      x: 0,
      y: 0,
    }
  }

  const xs = pairs.map(([x]) => x)
  const ys = pairs.map(([, y]) => y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)

  return {
    height: maxY - minY,
    width: maxX - minX,
    x: minX,
    y: minY,
  }
}

function measurePathElement(path: string | null): BoundingBox {
  const numbers = Array.from((path ?? '').matchAll(/-?\d*\.?\d+/g))
    .map(match => Number.parseFloat(match[0]))
    .filter(value => Number.isFinite(value))

  const xs: number[] = []
  const ys: number[] = []

  for (let index = 0; index < numbers.length; index += 2) {
    xs.push(numbers[index]!)
    if (numbers[index + 1] !== undefined)
      ys.push(numbers[index + 1]!)
  }

  if (!xs.length || !ys.length) {
    return {
      height: 0,
      width: 0,
      x: 0,
      y: 0,
    }
  }

  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)

  return {
    height: maxY - minY,
    width: maxX - minX,
    x: minX,
    y: minY,
  }
}

function readLength(element: Element, attribute: string) {
  const value = element.getAttribute(attribute)
  return Number.parseFloat(value ?? '') || 0
}

function resolveFontSize(element: Element) {
  const view = element.ownerDocument.defaultView
  const fontSize = view?.getComputedStyle(element).fontSize
  return Number.parseFloat(fontSize ?? '') || 16
}

function normalizeTextLines(text: string | null) {
  const lines = (text ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)

  return lines.length ? lines : ['']
}

function nextRenderId() {
  renderId += 1
  return `mermaid-${renderId}`
}

function isServerEnvironment() {
  return import.meta.env?.SSR ?? typeof window === 'undefined'
}
