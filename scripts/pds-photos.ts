import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import fg from 'fast-glob'
import { buildBskyPostRecord } from '../server/infra/pds/bsky-appview'
import { createCliPdsWriter, syncLatestCommitToSite } from '../server/infra/pds/cli'
import { readPhotoSidecar } from '../server/infra/pds/photo-metadata'
import { compressPhotoForDisplay, encodePhotoArchiveJxl, extractPhotoExif } from '../server/infra/pds/photo-processing'
import { generateDeterministicTid } from '../server/infra/pds/tid'
import {
  BSKY_POST_COLLECTION,
  buildPhotoCapture,
  CURRENT_PDS_SCHEMA_VERSION,
  isValidPhotoSlug,
  normalizePhotoSlug,
  PHOTO_COLLECTION,
  photoRecordCodec,
} from '../shared/atproto'

interface CliFlags {
  command: 'publish' | 'migrate'
  files: string[]
  slug?: string
  caption?: string
  location?: string
  tags: string[]
  bsky: boolean
  dryRun: boolean
}

function requireNextArg(rest: string[], index: number, flag: string): string {
  const value = rest[index]
  if (value === undefined)
    throw new Error(`Missing value for ${flag}`)
  return value
}

function parseArgs(argv: string[]): CliFlags {
  const [command, ...rest] = argv
  if (command !== 'publish' && command !== 'migrate') {
    throw new Error('Usage: tsx scripts/pds-photos.ts <publish|migrate> [files...] [--slug ...] [--caption ...] [--location ...] [--tags a,b] [--no-bsky] [--dry-run]')
  }

  const flags: CliFlags = {
    command,
    files: [],
    tags: [],
    bsky: true,
    dryRun: false,
  }

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (arg === '--slug')
      flags.slug = requireNextArg(rest, ++i, '--slug')
    else if (arg === '--caption')
      flags.caption = requireNextArg(rest, ++i, '--caption')
    else if (arg === '--location')
      flags.location = requireNextArg(rest, ++i, '--location')
    else if (arg === '--tags')
      flags.tags = requireNextArg(rest, ++i, '--tags').split(',').map(s => s.trim()).filter(Boolean)
    else if (arg === '--no-bsky')
      flags.bsky = false
    else if (arg === '--dry-run')
      flags.dryRun = true
    else if (!arg.startsWith('--'))
      flags.files.push(arg)
  }

  return flags
}

async function main() {
  const flags = parseArgs(process.argv.slice(2))
  const targets = flags.command === 'migrate'
    ? (await fg('photos/*.{jpg,jpeg,png,jxl,JPG,JPEG,PNG,JXL}', { cwd: process.cwd(), absolute: true })).sort()
    : flags.files.map(f => resolve(f))

  if (!targets.length)
    throw new Error('No photo files found to upload')

  const writer = flags.dryRun ? null : createCliPdsWriter()

  for (const filePath of targets) {
    const [buf, sidecar] = await Promise.all([
      readFile(filePath),
      readPhotoSidecar(filePath),
    ])
    const name = basename(filePath).replace(/\.\w+$/, '')

    const { exif, takenAt: exifTakenAt } = extractPhotoExif(buf)
    const [display, archiveJxl] = await Promise.all([
      compressPhotoForDisplay(buf),
      encodePhotoArchiveJxl(buf),
    ])
    const parsedSidecarDate = sidecar.date ? new Date(sidecar.date) : null
    const takenAt = parsedSidecarDate && !Number.isNaN(parsedSidecarDate.getTime())
      ? parsedSidecarDate.toISOString()
      : exifTakenAt
    const caption = flags.caption ?? sidecar.text
    const tags = flags.tags.length ? flags.tags : (sidecar.tags ?? [])
    const rawSlug = flags.slug
      ?? sidecar.slug
      ?? (flags.command === 'migrate'
        ? name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
        : undefined)
    let slug: string | undefined
    if (rawSlug?.trim()) {
      const normalized = normalizePhotoSlug(rawSlug)
      if (!isValidPhotoSlug(normalized))
        throw new Error(`Invalid photo slug "${rawSlug}" for ${name}`)
      slug = normalized
    }

    if (flags.dryRun) {
      console.log(`[dry-run] ${name} (slug=${slug ?? '-'}): ${display.width}x${display.height} (${display.bytes.byteLength} B display webp, ${archiveJxl.byteLength} B archival jxl, ${buf.byteLength} B source), EXIF=${JSON.stringify(exif)}${sidecar.location ? `, location=${sidecar.location}` : ''}`)
      continue
    }

    const [displayBlob, originalBlob] = await Promise.all([
      writer!.uploadBlob(display.bytes, 'image/webp'),
      writer!.uploadBlob(archiveJxl, 'image/jxl'),
    ])

    let bskyPostRef: { uri: string, cid: string } | undefined
    let rkey: string | undefined = flags.command === 'migrate'
      ? generateDeterministicTid(takenAt, buf)
      : undefined

    if (flags.bsky) {
      const bskyText = caption ? `${caption}${tags.length ? `\n\n${tags.map(t => `#${t}`).join(' ')}` : ''}` : (tags.map(t => `#${t}`).join(' ') || '📷')
      const bskyRecord = buildBskyPostRecord({
        text: bskyText.slice(0, 300),
        createdAt: new Date().toISOString(),
        lang: sidecar.lang,
        images: [{
          blob: displayBlob,
          alt: caption || name,
          aspectRatio: { width: display.width, height: display.height },
        }],
      })
      const createdPost = await writer!.createRecord(BSKY_POST_COLLECTION, bskyRecord)
      bskyPostRef = { uri: createdPost.uri, cid: createdPost.cid }
      rkey = createdPost.rkey
    }

    const capture = buildPhotoCapture({
      takenAt,
      exif,
      location: flags.location ?? sidecar.location,
    })

    const photoRecord = photoRecordCodec.parseCurrent({
      $type: PHOTO_COLLECTION,
      schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
      ...(slug ? { slug } : {}),
      ...(caption ? { caption } : {}),
      ...(sidecar.lang ? { lang: sidecar.lang } : {}),
      tags,
      asset: {
        display: displayBlob,
        original: originalBlob,
        dimensions: { width: display.width, height: display.height },
        placeholder: display.placeholder,
      },
      ...(capture ? { capture } : {}),
      ...(bskyPostRef ? { syndication: { bsky: bskyPostRef } } : {}),
      createdAt: takenAt || new Date().toISOString(),
    })

    const photoRef = rkey
      ? await writer!.putRecord(PHOTO_COLLECTION, rkey, photoRecord as unknown as Record<string, unknown>)
      : await writer!.createRecord(PHOTO_COLLECTION, photoRecord as unknown as Record<string, unknown>)

    console.log(`Published photo ${name} -> ${photoRef.uri}${bskyPostRef ? ` (bsky: ${bskyPostRef.uri})` : ''}`)
  }

  if (!flags.dryRun && writer)
    await syncLatestCommitToSite(writer)
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
