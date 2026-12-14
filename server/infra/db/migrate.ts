import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'

export async function runMigrations(options?: {
  databaseUrl?: string
  migrationsDir?: string
  readonlyRole?: string
}): Promise<string[]> {
  const databaseUrl = options?.databaseUrl ?? process.env.DATABASE_URL
  if (!databaseUrl)
    throw new Error('DATABASE_URL is required to run migrations')

  const migrationsDir = options?.migrationsDir ?? resolve(process.cwd(), 'migrations')
  const readonlyRole = options?.readonlyRole ?? process.env.DB_READONLY_ROLE
  const pool = new Pool({ connectionString: databaseUrl })

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)

    const files = (await readdir(migrationsDir))
      .filter(name => name.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b))

    const appliedRes = await pool.query('SELECT version FROM schema_migrations')
    const applied = new Set(appliedRes.rows.map(row => String(row.version)))
    const newlyApplied: string[] = []

    for (const file of files) {
      if (applied.has(file))
        continue

      const sql = await readFile(resolve(migrationsDir, file), 'utf8')
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file])
        await client.query('COMMIT')
        newlyApplied.push(file)
      }
      catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      }
      finally {
        client.release()
      }
    }

    if (readonlyRole) {
      if (!/^[a-z_][a-z0-9_]*$/.test(readonlyRole))
        throw new Error(`Invalid DB_READONLY_ROLE identifier: ${readonlyRole}`)
      await pool.query(`GRANT USAGE ON SCHEMA public TO "${readonlyRole}"`)
      await pool.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO "${readonlyRole}"`)
      await pool.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO "${readonlyRole}"`)
    }

    return newlyApplied
  }
  finally {
    await pool.end()
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  runMigrations()
    .then((applied) => {
      process.stdout.write(`${applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Schema up to date'}\n`)
    })
    .catch((err) => {
      console.error('Migration failed:', err)
      process.exitCode = 1
    })
}
