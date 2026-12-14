import { resolve } from 'node:path'
import { createCliPdsWriter, syncLatestCommitToSite } from '../server/infra/pds/cli'
import { importTelegramExportToPds } from '../server/ingest/telegram/import-export'

function parseArgs(argv: string[]) {
  const args = {
    exportDir: '',
    channelId: process.env.TELEGRAM_CHANNEL_ID,
    channelUsername: process.env.TELEGRAM_CHANNEL_USERNAME || 'kyiono',
    force: false,
    dryRun: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--force')
      args.force = true
    else if (arg === '--dry-run')
      args.dryRun = true
    else if (arg === '--channel-id' && argv[i + 1])
      args.channelId = argv[++i]
    else if (arg === '--username' && argv[i + 1])
      args.channelUsername = argv[++i]
    else if (!arg.startsWith('--') && !args.exportDir)
      args.exportDir = resolve(process.cwd(), arg)
  }

  return args
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.exportDir) {
    console.error('Usage: pnpm notes:import-telegram <export-dir> [--channel-id -100...] [--username channel] [--force] [--dry-run]')
    process.exit(1)
  }

  const writer = createCliPdsWriter()
  const { did } = await writer.getSession()

  const summary = await importTelegramExportToPds({
    exportDir: opts.exportDir,
    channelIdOverride: opts.channelId,
    channelUsername: opts.channelUsername,
    mainDid: did,
    pdsReader: writer,
    pdsWriter: writer,
    force: opts.force,
    dryRun: opts.dryRun,
  })

  process.stdout.write(
    `Imported ${summary.notesImported}/${summary.totalMessages} Telegram messages (${summary.skippedExisting} skipped, ${summary.mediaUploaded} blobs uploaded)${opts.dryRun ? ' [dry-run]' : ''}\n`,
  )

  if (!opts.dryRun && summary.notesImported > 0)
    await syncLatestCommitToSite(writer)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
