import { documentCatalog } from '../../infra/documents'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  return documentCatalog(event)
})
