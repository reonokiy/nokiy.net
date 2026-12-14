import type { BlobRef, PostAttachmentRecord } from '../shared/atproto'
import { readFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import fg from 'fast-glob'
import matter from 'gray-matter'
import sharp from 'sharp'
import { buildBskyPostRecord } from '../server/infra/pds/bsky-appview'
import { createCliPdsWriter, guessImageMimeType, syncLatestCommitToSite } from '../server/infra/pds/cli'
import {
  BSKY_POST_COLLECTION,
  CURRENT_PDS_SCHEMA_VERSION,
  DEFAULT_SITE_ORIGIN,
  normalizeSlug,
  POST_COLLECTION,
  postRecordCodec,
  slugToRkey,
} from '../shared/atproto'

interface CliFlags {
  command: 'publish' | 'migrate'
  files: string[]
  bsky: boolean
  dryRun: boolean
}

function parseArgs(argv: string[]): CliFlags {
  const [command, ...rest] = argv
  if (command !== 'publish' && command !== 'migrate')
    throw new Error('Usage: tsx scripts/pds-posts.ts <publish|migrate> [files...] [--bsky] [--dry-run]')

  const flags: CliFlags = {
    command,
    files: [],
    bsky: false,
    dryRun: false,
  }

  for (const arg of rest) {
    if (arg === '--bsky')
      flags.bsky = true
    else if (arg === '--dry-run')
      flags.dryRun = true
    else if (!arg.startsWith('--'))
      flags.files.push(arg)
  }

  return flags
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&apos;')
}

async function generateOgPng(title: string): Promise<Uint8Array> {
  const template = await readFile(resolve(process.cwd(), 'scripts/og-template.svg'), 'utf8')
  const lines = title.trim().split(/(.{0,30})(?:\s|$)/g).filter(Boolean)
  const data: Record<string, string> = {
    line1: escapeXmlText(lines[0] ?? ''),
    line2: escapeXmlText(lines[1] ?? ''),
    line3: escapeXmlText(lines[2] ?? ''),
  }
  const svg = template.replace(/\{\{([^}]+)\}\}/g, (_, key) => data[key] || '')
  const png = await sharp(Buffer.from(svg))
    .resize(Math.round(1200 * 1.1), Math.round(630 * 1.1))
    .png()
    .toBuffer()
  return new Uint8Array(png)
}

async function main() {
  const flags = parseArgs(process.argv.slice(2))
  const rootDir = process.cwd()
  const siteOrigin = (process.env.SITE_ORIGIN || DEFAULT_SITE_ORIGIN).replace(/\/+$/, '')

  const targets = flags.command === 'migrate'
    ? (await fg('seed/posts/**/*.md', { cwd: rootDir, absolute: true })).sort()
    : flags.files.map(f => resolve(f))

  if (!targets.length)
    throw new Error('No Markdown post files found')

  const writer = flags.dryRun ? null : createCliPdsWriter()

  for (const filePath of targets) {
    const raw = await readFile(filePath, 'utf8')
    const { data, content } = matter(raw)

    const relFromContent = filePath.includes('/seed/posts/')
      ? filePath.split('/seed/posts/')[1]!
      : basename(filePath)
    const slug = normalizeSlug(data.slug || relFromContent.replace(/\.md$/i, ''))
    const rkey = slugToRkey(slug)
    const title: string = data.title
      || content.split('\n').find(l => l.startsWith('# '))?.slice(2).trim()
      || basename(filePath, '.md')
    const parsedDate = data.date ? new Date(data.date) : null
    const publishedAt = parsedDate && !Number.isNaN(parsedDate.getTime())
      ? parsedDate.toISOString()
      : new Date().toISOString()
    const updatedAt = new Date().toISOString()

    if (flags.dryRun) {
      console.log(`[dry-run] post rkey=${rkey} slug=${slug} title="${title}" (${content.length} chars)`)
      continue
    }

    // Upload any local relative images referenced inside markdown
    const attachments: PostAttachmentRecord[] = []
    for (const match of content.matchAll(/!\[[^\]]*\]\((?!https?:\/\/|\/|blob:)([^)]+)\)/g)) {
      const refPath = match[1]!.trim()
      try {
        const imgBytes = await readFile(resolve(dirname(filePath), refPath))
        const uploaded = await writer!.uploadBlob(new Uint8Array(imgBytes), guessImageMimeType(refPath))
        attachments.push({ name: refPath, blob: uploaded })
      }
      catch {
        console.warn(`Skipping missing local image reference ${refPath} in ${slug}`)
      }
    }

    let ogBlob: BlobRef | undefined
    try {
      const ogBytes = await generateOgPng(title)
      ogBlob = await writer!.uploadBlob(ogBytes, 'image/png')
    }
    catch (err) {
      console.warn(`Skipping OG image generation for ${slug}:`, err)
    }

    // Preserve existing bskyPost binding on updates if already present
    const { did } = await writer!.getSession()
    const existing = await writer!.getRecord<unknown>(did, POST_COLLECTION, rkey)
    const parsedExisting = existing?.value ? postRecordCodec.safeParse(existing.value) : null
    let bskyPost = parsedExisting?.success ? parsedExisting.data.syndication?.bsky : undefined

    if (!bskyPost && (flags.bsky || data.bsky)) {
      const postUrl = `${siteOrigin}/posts/${slug}`
      const bskyRecord = buildBskyPostRecord({
        text: `${title}\n\n${postUrl}`.slice(0, 300),
        lang: data.lang || 'zh',
        external: {
          uri: postUrl,
          title,
          description: data.description || data.subtitle || title,
          ...(ogBlob && ogBlob.size <= 950_000 ? { thumb: ogBlob } : {}),
        },
      })
      const createdPost = await writer!.createRecord(BSKY_POST_COLLECTION, bskyRecord)
      bskyPost = { uri: createdPost.uri, cid: createdPost.cid }
    }

    const media = (ogBlob || attachments.length)
      ? {
          ...(ogBlob ? { ogImage: ogBlob } : {}),
          ...(attachments.length ? { attachments } : {}),
        }
      : undefined

    const place = data.place
      ? {
          name: String(data.place),
          ...(data.placeLink ? { url: String(data.placeLink) } : {}),
        }
      : undefined

    const record = postRecordCodec.parseCurrent({
      $type: POST_COLLECTION,
      schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
      slug,
      title,
      ...(data.subtitle ? { subtitle: String(data.subtitle) } : {}),
      ...(data.description ? { description: String(data.description) } : {}),
      content,
      meta: {
        lang: data.lang || 'zh',
        kind: data.type || 'blog',
        tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
        ...(data.duration ? { duration: String(data.duration) } : {}),
        ...(data.art ? { art: String(data.art) } : {}),
        ...(place ? { place } : {}),
        hidden: Boolean(data.hidden),
      },
      ...(media ? { media } : {}),
      origin: { kind: 'pds' as const },
      ...(bskyPost ? { syndication: { bsky: bskyPost } } : {}),
      publishedAt,
      updatedAt,
    })

    const result = await writer!.putRecord(POST_COLLECTION, rkey, record as unknown as Record<string, unknown>)
    console.log(`Published post ${slug} -> ${result.uri}${bskyPost ? ` (bsky: ${bskyPost.uri})` : ''}`)
  }

  if (!flags.dryRun && writer)
    await syncLatestCommitToSite(writer)
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
