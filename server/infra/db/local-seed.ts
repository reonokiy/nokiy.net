import type { ContentRepository } from './repository'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import fg from 'fast-glob'
import matter from 'gray-matter'
import sharp from 'sharp'
import { isValidPhotoSlug, normalizePhotoSlug, slugToRkey } from '../../../shared/atproto'
import { renderPostMarkdown } from '../markdown/render'
import { guessImageMimeType } from '../pds/cli'
import { extractPhotoExif, generatePhotoPlaceholder, readPhotoSidecar } from '../pds/photo-metadata'
import { generateDeterministicTid } from '../pds/tid'

export interface LocalSeedResult {
  blobResolver: (cid: string) => Promise<{ bytes: Uint8Array, contentType: string } | null>
  postCount: number
  photoCount: number
}

function makeSyntheticCid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex').slice(0, 48)
  return `bafkrei${hex}`
}

export async function seedRepositoryFromWorkspace(
  repo: ContentRepository,
  rootDir = process.cwd(),
): Promise<LocalSeedResult> {
  const blobFiles = new Map<string, { filePath: string, contentType: string }>()

  const postFiles = (await fg('seed/posts/**/*.md', { cwd: rootDir })).sort()
  for (const rel of postFiles) {
    const abs = resolve(rootDir, rel)
    const raw = await readFile(abs, 'utf8')
    const { data, content } = matter(raw)
    const slug = rel.replace(/^seed\/posts\//, '').replace(/\.md$/, '')
    const rkey = slugToRkey(slug)
    const cid = makeSyntheticCid(`post:${slug}:${raw}`)
    const title = data.title
      || content.split('\n').find(line => line.startsWith('# '))?.slice(2).trim()
      || basename(rel, '.md')
    const parsedDate = data.date ? new Date(data.date) : null
    const publishedAt = parsedDate && !Number.isNaN(parsedDate.getTime())
      ? parsedDate.toISOString()
      : new Date().toISOString()
    const { html: renderedHtml, toc } = await renderPostMarkdown(content, { renderMermaid: true })

    await repo.upsertPost({
      rkey,
      slug,
      cid,
      title,
      subtitle: data.subtitle ?? null,
      description: data.description ?? null,
      lang: data.lang || 'zh',
      type: data.type || 'blog',
      duration: data.duration ?? null,
      art: data.art ?? null,
      place: data.place ?? null,
      placeLink: data.placeLink ?? null,
      tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
      ogImageCid: null,
      contentMd: content,
      renderedHtml,
      toc,
      source: 'pds',
      outlineId: null,
      bskyPostUri: data.bskyPostUri ?? null,
      bskyPostCid: data.bskyPostCid ?? null,
      hidden: Boolean(data.hidden),
      publishedAt,
      updatedAt: publishedAt,
    })
  }

  const photoFiles = (await fg('photos/*.{jpg,jpeg,png,JPG,JPEG,PNG}', { cwd: rootDir })).sort()
  for (const rel of photoFiles) {
    const abs = resolve(rootDir, rel)
    const name = rel.replace(/^photos\//, '').replace(/\.\w+$/, '')
    const [meta, buf] = await Promise.all([
      readPhotoSidecar(abs),
      readFile(abs),
    ])

    const [rotatedMeta, placeholder] = await Promise.all([
      sharp(buf).rotate().metadata(),
      generatePhotoPlaceholder(buf),
    ])
    const { exif, takenAt: exifTakenAt } = extractPhotoExif(buf)

    const imageCid = makeSyntheticCid(`photo:${name}`)
    const contentType = guessImageMimeType(rel)
    blobFiles.set(imageCid, { filePath: abs, contentType })

    const parsedSidecarDate = meta.date ? new Date(meta.date) : null
    const takenAt = parsedSidecarDate && !Number.isNaN(parsedSidecarDate.getTime())
      ? parsedSidecarDate.toISOString()
      : exifTakenAt

    const rawSlug = meta.slug ? normalizePhotoSlug(meta.slug) : ''
    const slug = rawSlug && isValidPhotoSlug(rawSlug) ? rawSlug : null

    await repo.upsertPhoto({
      rkey: generateDeterministicTid(takenAt, buf),
      slug,
      cid: makeSyntheticCid(`photo-rec:${name}`),
      imageCid,
      originalCid: imageCid,
      mimeType: contentType,
      width: rotatedMeta.width ?? null,
      height: rotatedMeta.height ?? null,
      placeholder,
      caption: meta.text ?? null,
      lang: meta.lang ?? null,
      takenAt: takenAt ?? null,
      createdAt: takenAt ?? new Date().toISOString(),
      camera: exif.camera ?? null,
      lens: exif.lens ?? null,
      location: null,
      exif,
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      bskyPostUri: null,
      bskyPostCid: null,
      rawJson: { name, caption: meta.text },
    })
  }

  return {
    postCount: postFiles.length,
    photoCount: photoFiles.length,
    async blobResolver(cid: string) {
      const entry = blobFiles.get(cid)
      if (!entry)
        return null
      const bytes = new Uint8Array(await readFile(entry.filePath))
      return { bytes, contentType: entry.contentType }
    },
  }
}
