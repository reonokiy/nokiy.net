import type { Pool as PgPool, PoolClient } from 'pg'

export type PgRow = Record<string, unknown>
export type Queryable = Pick<PgPool, 'query'>

export function normalizePagination(
  limit?: number,
  offset?: number,
  defaults: { defaultLimit?: number, maxLimit?: number } = {},
): { limit: number, offset: number } {
  const defaultLimit = defaults.defaultLimit ?? 200
  const maxLimit = defaults.maxLimit ?? 500
  const safeLimit = typeof limit === 'number' && Number.isFinite(limit) ? Math.trunc(limit) : defaultLimit
  const safeOffset = typeof offset === 'number' && Number.isFinite(offset) ? Math.trunc(offset) : 0
  return {
    limit: Math.min(Math.max(safeLimit, 1), maxLimit),
    offset: Math.max(safeOffset, 0),
  }
}

export function toIsoString(value: unknown): string {
  if (!value)
    return new Date(0).toISOString()
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString()
}

export function asOptionalString(value: unknown): string | undefined {
  return value != null ? String(value) : undefined
}

export async function withTransaction<T>(pool: PgPool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  }
  catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  }
  finally {
    client.release()
  }
}
