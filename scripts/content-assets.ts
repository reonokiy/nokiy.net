import { basename, dirname } from 'node:path'
import fg from 'fast-glob'
import fs from 'fs-extra'
import matter from 'gray-matter'
import sharp from 'sharp'

// Generate share images in Node before Nuxt copies public assets to Workers.
await fs.emptyDir('public/og')
const template = await fs.readFile('scripts/og-template.svg', 'utf8')
for (const file of await fg('content/posts/**/*.md')) {
  if (basename(file) === 'index.md')
    continue
  const { data } = matter(await fs.readFile(file, 'utf8'))
  if (!data.title || data.image)
    continue
  const output = `public/og/${basename(file, '.md')}.png`
  await fs.ensureDir(dirname(output))
  const lines = String(data.title).trim().match(/.{1,30}/gu) || []
  const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const svg = template.replace(/\{\{line(\d)\}\}/g, (_, number) => escape(lines[Number(number) - 1] || ''))
  await sharp(Buffer.from(svg)).resize(1320, 693).png().toFile(output)
}
