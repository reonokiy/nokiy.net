import type { BlobRef, StrongRef } from '../../../shared/atproto'
import { extractRkey, validatePdsRecordForWrite } from '../../../shared/atproto'

export class PdsHttpError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'PdsHttpError'
    this.status = status
  }
}

export interface PdsListedRecord<T = Record<string, unknown>> {
  uri: string
  cid: string
  rkey: string
  value: T
}

export interface PdsReader {
  readonly baseUrl: string
  getLatestCommit: (did: string) => Promise<{ cid: string, rev: string }>
  listAllRecords: <T = Record<string, unknown>>(did: string, collection: string) => Promise<PdsListedRecord<T>[]>
  getRecord: <T = Record<string, unknown>>(did: string, collection: string, rkey: string) => Promise<PdsListedRecord<T> | null>
  getBlob: (did: string, cid: string) => Promise<{ bytes: Uint8Array, contentType: string }>
}

export interface PdsWriteOperation {
  $type: 'com.atproto.repo.applyWrites#create' | 'com.atproto.repo.applyWrites#update' | 'com.atproto.repo.applyWrites#delete'
  collection: string
  rkey?: string
  value?: Record<string, unknown>
}

export interface PdsWriter extends PdsReader {
  getSession: () => Promise<{ did: string, accessJwt: string }>
  uploadBlob: (bytes: Uint8Array, mimeType: string) => Promise<BlobRef>
  createRecord: (collection: string, record: Record<string, unknown>, rkey?: string) => Promise<StrongRef & { rkey: string }>
  putRecord: (collection: string, rkey: string, record: Record<string, unknown>) => Promise<StrongRef>
  deleteRecord: (collection: string, rkey: string) => Promise<void>
  applyWrites: (writes: PdsWriteOperation[]) => Promise<Array<{ uri?: string, cid?: string }>>
}

export function createPdsReader(pdsUrl: string, http: typeof fetch = fetch): PdsReader {
  const baseUrl = pdsUrl.replace(/\/+$/, '')

  return {
    baseUrl,

    async getLatestCommit(did: string) {
      const url = `${baseUrl}/xrpc/com.atproto.sync.getLatestCommit?did=${encodeURIComponent(did)}`
      const res = await http(url, { signal: AbortSignal.timeout(15_000) })
      if (!res.ok)
        throw new PdsHttpError(`PDS getLatestCommit failed with HTTP ${res.status}`, res.status)
      const data = await res.json() as { cid?: string, rev?: string }
      if (!data.cid || !data.rev)
        throw new Error('PDS getLatestCommit returned incomplete commit metadata')
      return { cid: data.cid, rev: data.rev }
    },

    async listAllRecords<T = Record<string, unknown>>(did: string, collection: string) {
      const records: PdsListedRecord<T>[] = []
      let cursor: string | undefined

      for (let page = 0; page < 200; page++) {
        const params = new URLSearchParams({
          repo: did,
          collection,
          limit: '100',
        })
        if (cursor)
          params.set('cursor', cursor)

        const res = await http(`${baseUrl}/xrpc/com.atproto.repo.listRecords?${params.toString()}`, {
          signal: AbortSignal.timeout(20_000),
        })
        if (res.status === 400 || res.status === 404)
          break
        if (!res.ok)
          throw new PdsHttpError(`PDS listRecords(${collection}) failed with HTTP ${res.status}`, res.status)

        const data = await res.json() as {
          records?: Array<{ uri: string, cid: string, value: T }>
          cursor?: string
        }

        for (const item of data.records ?? []) {
          records.push({
            uri: item.uri,
            cid: item.cid,
            rkey: extractRkey(item.uri),
            value: item.value,
          })
        }

        if (!data.cursor || !(data.records?.length))
          break
        cursor = data.cursor
      }

      return records
    },

    async getRecord<T = Record<string, unknown>>(did: string, collection: string, rkey: string) {
      const params = new URLSearchParams({ repo: did, collection, rkey })
      const res = await http(`${baseUrl}/xrpc/com.atproto.repo.getRecord?${params.toString()}`, {
        signal: AbortSignal.timeout(15_000),
      })
      if (res.status === 400 || res.status === 404)
        return null
      if (!res.ok)
        throw new PdsHttpError(`PDS getRecord failed with HTTP ${res.status}`, res.status)
      const data = await res.json() as { uri: string, cid: string, value: T }
      return {
        uri: data.uri,
        cid: data.cid,
        rkey: extractRkey(data.uri),
        value: data.value,
      }
    },

    async getBlob(did: string, cid: string) {
      const params = new URLSearchParams({ did, cid })
      const res = await http(`${baseUrl}/xrpc/com.atproto.sync.getBlob?${params.toString()}`, {
        signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok)
        throw new PdsHttpError(`PDS getBlob(${cid}) failed with HTTP ${res.status}`, res.status)
      const bytes = new Uint8Array(await res.arrayBuffer())
      const contentType = res.headers.get('content-type') || 'application/octet-stream'
      return { bytes, contentType }
    },
  }
}

export function createPdsWriter(options: {
  pdsUrl: string
  identifier: string
  appPassword: string
  http?: typeof fetch
}): PdsWriter {
  const http = options.http ?? fetch
  const reader = createPdsReader(options.pdsUrl, http)
  const baseUrl = reader.baseUrl

  let cachedSession: { did: string, accessJwt: string, createdAt: number } | undefined
  let inflightLogin: Promise<{ did: string, accessJwt: string }> | undefined

  async function login(): Promise<{ did: string, accessJwt: string }> {
    const res = await http(`${baseUrl}/xrpc/com.atproto.server.createSession`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: options.identifier,
        password: options.appPassword,
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok)
      throw new PdsHttpError(`PDS createSession failed with HTTP ${res.status}`, res.status)
    const data = await res.json() as { did?: string, accessJwt?: string }
    if (!data.did || !data.accessJwt)
      throw new Error('PDS createSession returned incomplete session')
    cachedSession = { did: data.did, accessJwt: data.accessJwt, createdAt: Date.now() }
    return { did: data.did, accessJwt: data.accessJwt }
  }

  async function getSession(forceRefresh = false): Promise<{ did: string, accessJwt: string }> {
    if (!forceRefresh && cachedSession && Date.now() - cachedSession.createdAt < 45 * 60_000)
      return { did: cachedSession.did, accessJwt: cachedSession.accessJwt }
    if (!inflightLogin || forceRefresh) {
      const pending = login().finally(() => {
        if (inflightLogin === pending)
          inflightLogin = undefined
      })
      inflightLogin = pending
    }
    return inflightLogin
  }

  async function authedFetch(path: string, init: RequestInit, timeoutMs = 30_000): Promise<Response> {
    let session = await getSession(false)
    const buildHeaders = (jwt: string) => ({
      ...(init.headers as Record<string, string> | undefined),
      Authorization: `Bearer ${jwt}`,
    })
    let res = await http(`${baseUrl}${path}`, {
      ...init,
      headers: buildHeaders(session.accessJwt),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.status === 401) {
      session = await getSession(true)
      res = await http(`${baseUrl}${path}`, {
        ...init,
        headers: buildHeaders(session.accessJwt),
        signal: AbortSignal.timeout(timeoutMs),
      })
    }
    return res
  }

  async function xrpcJsonPost<T>(
    path: string,
    payload: Record<string, unknown>,
    errorLabel: string,
    options?: { allow404?: boolean },
  ): Promise<T | null> {
    const res = await authedFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (options?.allow404 && res.status === 404)
      return null
    if (!res.ok)
      throw new PdsHttpError(`${errorLabel} failed with HTTP ${res.status}`, res.status)
    if (res.status === 204)
      return null
    const text = await res.text()
    return text ? JSON.parse(text) as T : null
  }

  return {
    ...reader,
    getSession: () => getSession(false),

    async uploadBlob(bytes: Uint8Array, mimeType: string) {
      const res = await authedFetch('/xrpc/com.atproto.repo.uploadBlob', {
        method: 'POST',
        headers: { 'Content-Type': mimeType },
        body: new Blob([bytes as BlobPart], { type: mimeType }),
      }, 60_000)
      if (!res.ok)
        throw new PdsHttpError(`PDS uploadBlob failed with HTTP ${res.status}`, res.status)
      const data = await res.json() as { blob?: BlobRef }
      if (!data.blob)
        throw new Error('PDS uploadBlob returned no blob reference')
      return data.blob
    },

    async createRecord(collection: string, record: Record<string, unknown>, rkey?: string) {
      const validated = validatePdsRecordForWrite(collection, record)
      const { did } = await getSession(false)
      const body: Record<string, unknown> = { repo: did, collection, record: validated }
      if (rkey)
        body.rkey = rkey
      const data = await xrpcJsonPost<{ uri?: string, cid?: string }>(
        '/xrpc/com.atproto.repo.createRecord',
        body,
        `PDS createRecord(${collection})`,
      )
      if (!data?.uri || !data.cid)
        throw new Error('PDS createRecord returned incomplete reference')
      return { uri: data.uri, cid: data.cid, rkey: extractRkey(data.uri) }
    },

    async putRecord(collection: string, rkey: string, record: Record<string, unknown>) {
      const validated = validatePdsRecordForWrite(collection, record)
      const { did } = await getSession(false)
      const data = await xrpcJsonPost<{ uri?: string, cid?: string }>(
        '/xrpc/com.atproto.repo.putRecord',
        { repo: did, collection, rkey, record: validated },
        `PDS putRecord(${collection}/${rkey})`,
      )
      if (!data?.uri || !data.cid)
        throw new Error('PDS putRecord returned incomplete reference')
      return { uri: data.uri, cid: data.cid }
    },

    async deleteRecord(collection: string, rkey: string) {
      const { did } = await getSession(false)
      await xrpcJsonPost(
        '/xrpc/com.atproto.repo.deleteRecord',
        { repo: did, collection, rkey },
        `PDS deleteRecord(${collection}/${rkey})`,
        { allow404: true },
      )
    },

    async applyWrites(writes: PdsWriteOperation[]) {
      const validatedWrites = writes.map(op =>
        op.value
          ? { ...op, value: validatePdsRecordForWrite(op.collection, op.value) }
          : op,
      )
      const { did } = await getSession(false)
      const data = await xrpcJsonPost<{ results?: Array<{ uri?: string, cid?: string }> }>(
        '/xrpc/com.atproto.repo.applyWrites',
        { repo: did, writes: validatedWrites },
        'PDS applyWrites',
      )
      return data?.results ?? []
    },
  }
}
