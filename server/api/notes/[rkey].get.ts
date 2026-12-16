import { isValidRkey } from '../../../shared/atproto'
import { respondWithJsonCache } from '../../infra/api-cache'
import { getRuntimeContext } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  const rkey = getRouterParam(event, 'rkey') || ''
  if (!isValidRkey(rkey))
    throw createError({ statusCode: 400, message: 'Invalid note rkey' })

  const { repo } = await getRuntimeContext()
  const note = await repo.getNoteByRkey(rkey)
  if (!note)
    throw createError({ statusCode: 404, message: 'Note not found' })

  return respondWithJsonCache(event, note, 'public, max-age=30, stale-while-revalidate=300')
})
