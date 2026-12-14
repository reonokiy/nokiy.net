import type { PhotoRecord } from '../../shared/atproto'
import type { ContentRepository } from '../infra/db/repository'
import type { PdsReader } from '../infra/pds/client'
import {
  PHOTO_COLLECTION,
  photoCaptureToExif,
  photoRecordCodec,
} from '../../shared/atproto'

export async function syncPhotosFromPds(deps: {
  pdsReader: PdsReader
  repo: ContentRepository
  did: string
}): Promise<{ synced: number, deleted: number }> {
  const records = await deps.pdsReader.listAllRecords<unknown>(deps.did, PHOTO_COLLECTION)
  const validRecords: Array<{ rkey: string, cid: string, value: PhotoRecord }> = []
  for (const item of records) {
    const parsed = photoRecordCodec.safeParse(item.value)
    if (!parsed.success)
      continue
    validRecords.push({ rkey: item.rkey, cid: item.cid, value: parsed.data })
  }
  const activeRkeys = validRecords.map(item => item.rkey)

  const deleted = await deps.repo.deleteRemovedPhotos(activeRkeys)

  for (const item of validRecords) {
    const value = item.value
    const exif = photoCaptureToExif(value.capture)
    await deps.repo.upsertPhoto({
      rkey: item.rkey,
      slug: value.slug ?? null,
      cid: item.cid,
      imageCid: value.asset.display.ref.$link,
      originalCid: value.asset.original?.ref.$link ?? null,
      mimeType: value.asset.display.mimeType || 'image/webp',
      width: value.asset.dimensions?.width ?? null,
      height: value.asset.dimensions?.height ?? null,
      placeholder: value.asset.placeholder ?? null,
      caption: value.caption ?? null,
      lang: value.lang ?? null,
      takenAt: value.capture?.takenAt ?? null,
      createdAt: value.createdAt,
      camera: value.capture?.gear?.camera ?? null,
      lens: value.capture?.gear?.lens ?? null,
      location: value.capture?.location?.name ?? null,
      exif,
      tags: value.tags,
      bskyPostUri: value.syndication?.bsky?.uri ?? null,
      bskyPostCid: value.syndication?.bsky?.cid ?? null,
      rawJson: value as unknown as Record<string, unknown>,
    })
  }

  return { synced: activeRkeys.length, deleted }
}
