import { isValidLinkPreviewThumbHash } from '../../../infra/link-preview'
import { BlobRequestValidationError, serveBlobRequest } from '../../../infra/media/serve-blob'
import { getRuntimeContext } from '../../../infra/runtime'

class LinkPreviewThumbNotFoundError extends Error {
  constructor() {
    super('Link preview thumbnail not found')
    this.name = 'LinkPreviewThumbNotFoundError'
  }
}

export default defineEventHandler(async (event) => {
  if (event.method !== 'GET' && event.method !== 'HEAD')
    throw createError({ statusCode: 405, statusMessage: 'Method Not Allowed' })

  const hash = (getRouterParam(event, 'hash') || '').toLowerCase()
  if (!isValidLinkPreviewThumbHash(hash))
    throw createError({ statusCode: 400, statusMessage: 'Invalid thumbnail hash' })

  const query = getQuery(event)
  const { repo, mediaTranscodeCache } = await getRuntimeContext()

  try {
    const result = await serveBlobRequest({
      cid: `lp-${hash}`,
      method: event.method,
      queryWidth: query.w,
      queryFormat: query.f,
      acceptHeader: getRequestHeader(event, 'accept'),
      rangeHeader: getRequestHeader(event, 'range'),
      ifNoneMatch: getRequestHeader(event, 'if-none-match'),
      mediaTranscodeCache,
      fetchRawBlob: async () => {
        const thumb = await repo.getLinkPreviewThumbByHash(hash)
        if (!thumb)
          throw new LinkPreviewThumbNotFoundError()
        return {
          bytes: thumb.bytes,
          contentType: thumb.contentType,
        }
      },
    })

    if (result.statusCode !== 200)
      setResponseStatus(event, result.statusCode)
    setResponseHeaders(event, result.headers)
    return result.body
  }
  catch (err) {
    if (err instanceof BlobRequestValidationError)
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    if (err instanceof LinkPreviewThumbNotFoundError)
      throw createError({ statusCode: 404, statusMessage: 'Link preview thumbnail not found' })
    throw createError({ statusCode: 500, statusMessage: 'Failed to serve link preview thumbnail' })
  }
})
