import { getRuntimeContext } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  try {
    const { repo } = await getRuntimeContext()
    const ok = await repo.ping()
    if (!ok)
      setResponseStatus(event, 503)
    return { ok }
  }
  catch {
    setResponseStatus(event, 503)
    return { ok: false }
  }
})
