import { outlineArticle } from '../../utils/outline/article'
import { useOutline } from '../../utils/outline/context'
import { documentSummary } from '../../utils/outline/core'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const id = getRouterParam(event, 'id') || ''
  if (!/^[a-f\d-]{36}$/i.test(id))
    throw createError({ statusCode: 404, statusMessage: 'Document not found' })
  const client = await useOutline(event)
  const { document, rendered } = await outlineArticle(client, id)
  return {
    ...documentSummary(document),
    sourceUrl: new URL(document.url, client.config.baseUrl).href,
    ...rendered,
  }
})
