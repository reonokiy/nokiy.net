import { isValidRkey } from '../../../shared/atproto'
import { getRuntimeContext } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  const rkey = getRouterParam(event, 'rkey') || ''
  if (!isValidRkey(rkey))
    throw createError({ statusCode: 400, message: 'Invalid note rkey' })

  const { repo } = await getRuntimeContext()
  const note = await repo.getNoteByRkey(rkey)
  if (!note)
    throw createError({ statusCode: 404, message: 'Note not found' })

  setResponseHeader(event, 'Cache-Control', 'public, max-age=30, stale-while-revalidate=300')
  return note
})
