import { isValidPhotoSlug, isValidRkey, normalizePhotoSlug } from '../../../shared/atproto'
import { getRuntimeContext } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  const identifier = getRouterParam(event, 'rkey') || ''
  const normalizedSlug = normalizePhotoSlug(identifier)
  if (!isValidRkey(identifier) && !isValidPhotoSlug(normalizedSlug))
    throw createError({ statusCode: 400, statusMessage: 'Invalid photo rkey' })

  const { repo } = await getRuntimeContext()
  const photo = await repo.getPhotoBySlugOrRkey(identifier)
  if (!photo)
    throw createError({ statusCode: 404, statusMessage: 'Photo not found' })

  setResponseHeader(event, 'Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  return photo
})
