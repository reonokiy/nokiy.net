import { isValidCid } from '../../../shared/atproto'
import { BlobRequestValidationError, serveBlobRequest } from '../../infra/media/serve-blob'
import { PdsHttpError } from '../../infra/pds/client'
import { getRuntimeContext } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  if (event.method !== 'GET' && event.method !== 'HEAD')
    throw createError({ statusCode: 405, statusMessage: 'Method Not Allowed' })

  const cid = getRouterParam(event, 'cid') || ''
  if (!isValidCid(cid))
    throw createError({ statusCode: 400, statusMessage: 'Invalid CID' })

  const query = getQuery(event)
  const { config, pdsReader, mediaTranscodeCache, localStaticPhotoResolver } = await getRuntimeContext()

  try {
    const result = await serveBlobRequest({
      cid,
      method: event.method,
      queryWidth: query.w,
      queryFormat: query.f,
      acceptHeader: getRequestHeader(event, 'accept'),
      rangeHeader: getRequestHeader(event, 'range'),
      ifNoneMatch: getRequestHeader(event, 'if-none-match'),
      mediaTranscodeCache,
      fetchRawBlob: async () => {
        const resolved = localStaticPhotoResolver ? await localStaticPhotoResolver(cid) : null
        return resolved ?? await pdsReader.getBlob(config.mainDid, cid)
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
    if (err instanceof PdsHttpError && err.status >= 500)
      throw createError({ statusCode: 502, statusMessage: 'Upstream blob storage unavailable' })
    throw createError({ statusCode: 404, statusMessage: 'Blob not found' })
  }
})
