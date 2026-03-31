import 'vue-router'

declare module 'vue-router' {
  interface RouteMeta {
    frontmatter: any
  }
}

declare module 'virtual:photo-meta' {
  const meta: Record<string, { width: number, height: number, placeholder: string }>
  export default meta
}
