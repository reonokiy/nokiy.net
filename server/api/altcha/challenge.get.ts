import { getRuntimeContext } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  const { altcha } = await getRuntimeContext()
  if (!altcha)
    throw createError({ statusCode: 503, statusMessage: 'ALTCHA is not configured' })
  const challenge = await altcha.createChallenge()
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return challenge
})
