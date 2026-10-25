import type { H3Event } from 'h3'

interface Statement {
  bind: (...values: (string | number | null)[]) => Statement
  first: <T>() => Promise<T | null>
  all: <T>() => Promise<{ results: T[] }>
  run: () => Promise<unknown>
}

export interface OutlineDatabase {
  prepare: (sql: string) => Statement
}

interface Entry {
  value: string
  expires: number
}

export interface OutlineStore {
  get: (key: string) => Promise<string | null>
  getMany: (keys: string[]) => Promise<Map<string, string>>
  set: (key: string, value: string, ttl?: number) => Promise<void>
}

export async function outlineStore(event: H3Event): Promise<OutlineStore> {
  if (import.meta.dev) {
    const storage = useStorage('outline')
    const local: OutlineStore = {
      async get(key) {
        const entry = await storage.getItem<Entry>(key)
        return entry && (!entry.expires || entry.expires > Date.now()) ? entry.value : null
      },
      async getMany(keys) {
        const entries = await Promise.all(keys.map(async key => [key, await local.get(key)] as const))
        return new Map(entries.filter((entry): entry is readonly [string, string] => entry[1] !== null))
      },
      async set(key, value, ttl = 0) {
        await storage.setItem(key, { value, expires: ttl ? Date.now() + ttl : 0 })
      },
    }
    return local
  }

  const db = event.context.cloudflare?.env?.OUTLINE_DB as OutlineDatabase | undefined
  if (!db)
    throw createError({ statusCode: 503, statusMessage: 'Outline storage is not configured' })
  return createD1Store(db)
}

export function createD1Store(db: OutlineDatabase): OutlineStore {
  return {
    async get(key) {
      const row = await db.prepare('SELECT value FROM outline_state WHERE key = ? AND (expires = 0 OR expires > ?)').bind(key, Date.now()).first<{ value: string }>()
      return row?.value ?? null
    },
    async getMany(keys) {
      const entries = new Map<string, string>()
      // Leave room for the expiry parameter within D1's SQL parameter limit.
      for (let offset = 0; offset < keys.length; offset += 90) {
        const batch = keys.slice(offset, offset + 90)
        const { results } = await db.prepare(`SELECT key, value FROM outline_state WHERE key IN (${batch.map(() => '?').join(', ')}) AND (expires = 0 OR expires > ?)`)
          .bind(...batch, Date.now())
          .all<{ key: string, value: string }>()
        for (const row of results)
          entries.set(row.key, row.value)
      }
      return entries
    },
    async set(key, value, ttl = 0) {
      await db.prepare('INSERT INTO outline_state (key, value, expires) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires')
        .bind(key, value, ttl ? Date.now() + ttl : 0)
        .run()
    },
  }
}
