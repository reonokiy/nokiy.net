import { useOutline } from '../../../utils/outline/context'

export default defineEventHandler(async (event) => {
  setResponseHeaders(event, { 'Cache-Control': 'no-store', 'Content-Type': 'text/markdown; charset=utf-8' })
  const id = getRouterParam(event, 'id') || ''
  if (!/^[a-f\d-]{36}$/i.test(id))
    throw createError({ statusCode: 404, statusMessage: 'Document not found' })
  const client = await useOutline(event)
  const document = await client.document(id)
  return `# ${document.title}\n\n${document.text}\n`
})
