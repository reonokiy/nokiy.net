import { documentCatalog } from '../../utils/documents'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return documentCatalog(event)
})
