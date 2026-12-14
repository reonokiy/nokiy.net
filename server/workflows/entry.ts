import * as restate from '@restatedev/restate-sdk'
import { loadServerConfig } from '../infra/config'
import { createPgRepository } from '../infra/db/repository'
import { createRestateServices } from './index'
import { createInternalMediaServer } from './internal-media'

async function main() {
  const config = loadServerConfig()
  if (!config.databaseUrl)
    throw new Error('DATABASE_URL is required for nokiy-net-sync Restate deployment')

  const repo = createPgRepository(config.databaseUrl)
  const services = createRestateServices({ config, repo })

  const server = restate.createEndpointHandler({
    services: [
      services.pdsRepoSync,
      services.outlineToPdsSync,
      services.telegramIngest,
      services.telegramAlbumBuffer,
      services.threadCommentSync,
      services.anonymousComment,
      services.photoAdmin,
    ],
  })

  const { createServer } = await import('node:http2')
  const httpServer = createServer({ allowHTTP1: true }, server)
  const internalMediaServer = createInternalMediaServer({
    config,
    getMainWriter: services.getMainWriter,
  })

  httpServer.listen(config.restatePort, '0.0.0.0', () => {
    process.stdout.write(`nokiy-net-sync Restate endpoint listening on :${config.restatePort}\n`)
  })

  internalMediaServer.listen(config.internalAdminPort, '0.0.0.0', () => {
    process.stdout.write(`nokiy-net-sync internal media server listening on :${config.internalAdminPort}\n`)
  })

  const shutdown = async () => {
    httpServer.close()
    internalMediaServer.close()
    await repo.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((err) => {
  console.error('Failed to start Restate worker:', err)
  process.exit(1)
})
