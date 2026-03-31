import generatedMeta from 'virtual:photo-meta'

export interface PhotoMate {
  date?: string
  text?: string
  lang?: string
  blurhash?: string
}

export interface Photo extends PhotoMate {
  name: string
  url: string
  width?: number
  height?: number
  placeholder?: string
}

const metaInfo = Object.entries(
  import.meta.glob<PhotoMate>('./**/*.json', {
    eager: true,
    import: 'default',
  }),
).map(([name, data]) => {
  name = name.replace(/\.\w+$/, '').replace(/^\.\//, '')
  return { name, data }
})

const photos = Object.entries(
  import.meta.glob<string>('./**/*.{jpg,png,JPG,PNG}', {
    eager: true,
    query: '?url',
    import: 'default',
  }),
)
  .map(([name, url]): Photo => {
    name = name.replace(/\.\w+$/, '').replace(/^\.\//, '')
    const { width, height, placeholder } = generatedMeta[name] ?? {}
    return {
      ...metaInfo.find(info => info.name === name)?.data,
      name,
      url,
      width,
      height,
      placeholder,
    }
  })
  .sort((a, b) => {
    if (a.date && b.date)
      return b.date.localeCompare(a.date)
    if (a.date)
      return -1
    if (b.date)
      return 1
    return b.name.localeCompare(a.name)
  })

export default photos
