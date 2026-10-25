import { outlineArticle } from '../../../../utils/outline/article'
import { useOutline } from '../../../../utils/outline/context'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const id = getRouterParam(event, 'id') || ''
  const attachment = getRouterParam(event, 'attachment') || ''
  if (!/^[a-f\d-]{36}$/i.test(id) || !/^[a-f\d-]{36}$/i.test(attachment))
    throw createError({ statusCode: 404, statusMessage: 'Attachment not found' })
  const client = await useOutline(event)
  const { rendered } = await outlineArticle(client, id)
  if (!rendered.attachments.includes(attachment))
    throw createError({ statusCode: 404, statusMessage: 'Attachment not found' })
  const response = await fetch(`${client.config.baseUrl}/api/attachments.redirect`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${client.config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: attachment }),
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  })
  const location = response.headers.get('location')
  if (response.status !== 302 || !location)
    throw createError({ statusCode: 502, statusMessage: 'Outline attachment is unavailable' })
  const url = new URL(location, client.config.baseUrl)
  if (url.protocol !== 'https:' || url.username || url.password)
    throw createError({ statusCode: 502, statusMessage: 'Invalid Outline attachment URL' })
  return sendRedirect(event, url.href, 302)
})
