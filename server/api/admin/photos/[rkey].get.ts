import { isValidPhotoSlug, isValidRkey, normalizePhotoSlug } from '../../../../shared/atproto'
import { requireAdminSession } from '../../../infra/auth/oidc'
import { getRuntimeContext } from '../../../infra/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const { config, repo } = await getRuntimeContext()
  requireAdminSession(event, config)

  const identifier = getRouterParam(event, 'rkey') || ''
  const normalizedSlug = normalizePhotoSlug(identifier)
  if (!isValidRkey(identifier) && !isValidPhotoSlug(normalizedSlug))
    throw createError({ statusCode: 400, statusMessage: 'Invalid photo rkey' })

  const photo = await repo.getPhotoBySlugOrRkey(identifier)
  if (!photo)
    throw createError({ statusCode: 404, statusMessage: 'Photo not found' })

  return photo
})
