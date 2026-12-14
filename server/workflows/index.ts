import type { ServerConfig } from '../infra/config'
import type { ContentRepository } from '../infra/db/repository'
import type { PdsReader, PdsWriter } from '../infra/pds/client'
import type { TelegramBotClient } from '../ingest/telegram/client'
import * as restate from '@restatedev/restate-sdk'
import { createPdsReader, createPdsWriter } from '../infra/pds/client'
import { createTelegramBotClient } from '../ingest/telegram/client'
import { createCommentSubmitService } from './comment-submit'
import { createOutlineSyncObject } from './outline-sync'
import { createPdsRepoSyncObject } from './pds-repo-sync'
import { createPhotoAdminObject } from './photo-admin'
import { createTelegramWorkflowObjects } from './telegram-ingest'
import { createThreadCommentSyncObject } from './thread-comment-sync'

export interface RestateRuntimeDeps {
  config: ServerConfig
  repo: ContentRepository
  pdsReader?: PdsReader
  mainWriter?: PdsWriter
  guestbookWriter?: PdsWriter
  telegramClient?: TelegramBotClient
  http?: typeof fetch
}

export function createRestateServices(deps: RestateRuntimeDeps) {
  const http = deps.http ?? fetch
  const pdsReader = deps.pdsReader ?? createPdsReader(deps.config.pdsInternalUrl, http)
  let cachedMainWriter: PdsWriter | undefined = deps.mainWriter
  let cachedGuestbookWriter: PdsWriter | undefined = deps.guestbookWriter
  let cachedTelegramClient: TelegramBotClient | undefined = deps.telegramClient

  function getMainWriter(): PdsWriter {
    if (cachedMainWriter)
      return cachedMainWriter
    if (!deps.config.mainIdentifier || !deps.config.mainAppPassword)
      throw new restate.TerminalError('Main PDS write credentials are not configured', { errorCode: 503 })
    cachedMainWriter = createPdsWriter({
      pdsUrl: deps.config.pdsInternalUrl,
      identifier: deps.config.mainIdentifier,
      appPassword: deps.config.mainAppPassword,
      http,
    })
    return cachedMainWriter
  }

  function getGuestbookWriter(): PdsWriter {
    if (cachedGuestbookWriter)
      return cachedGuestbookWriter
    if (!deps.config.guestbookIdentifier || !deps.config.guestbookAppPassword)
      throw new restate.TerminalError('Guestbook PDS credentials are not configured', { errorCode: 503 })
    cachedGuestbookWriter = createPdsWriter({
      pdsUrl: deps.config.pdsInternalUrl,
      identifier: deps.config.guestbookIdentifier,
      appPassword: deps.config.guestbookAppPassword,
      http,
    })
    return cachedGuestbookWriter
  }

  function getTelegramClient(): TelegramBotClient | undefined {
    if (cachedTelegramClient)
      return cachedTelegramClient
    if (!deps.config.telegramBotToken)
      return undefined
    cachedTelegramClient = createTelegramBotClient({
      botToken: deps.config.telegramBotToken,
      apiBaseUrl: deps.config.telegramApiBaseUrl,
      http,
    })
    return cachedTelegramClient
  }

  const pdsRepoSync = createPdsRepoSyncObject({
    config: deps.config,
    repo: deps.repo,
    pdsReader,
  })

  const outlineToPdsSync = createOutlineSyncObject({
    config: deps.config,
    pdsReader,
    getMainWriter,
    pdsRepoSync,
    http,
  })

  const { telegramIngest, telegramAlbumBuffer } = createTelegramWorkflowObjects({
    config: deps.config,
    pdsReader,
    getMainWriter,
    getTelegramClient,
    pdsRepoSync,
  })

  const threadCommentSync = createThreadCommentSyncObject({
    config: deps.config,
    repo: deps.repo,
    pdsReader,
    http,
  })

  const anonymousComment = createCommentSubmitService({
    repo: deps.repo,
    getGuestbookWriter,
  })

  const photoAdmin = createPhotoAdminObject({
    config: deps.config,
    repo: deps.repo,
    pdsReader,
    getMainWriter,
    pdsRepoSync,
  })

  return {
    pdsRepoSync,
    outlineToPdsSync,
    telegramIngest,
    telegramAlbumBuffer,
    threadCommentSync,
    anonymousComment,
    photoAdmin,
    getMainWriter,
  }
}
