import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'

/** Applies db/migrations/*.sql in order, once each, inside one transaction per file. */
export async function migrate(databaseUrl: string, dir = join(process.cwd(), 'db', 'migrations')): Promise<string[]> {
  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()
  const applied: string[] = []
  try {
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
    await client.query('SELECT pg_advisory_lock(7291)')
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name as string))
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(f)) continue
      await client.query('BEGIN')
      try {
        await client.query(readFileSync(join(dir, f), 'utf8'))
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f])
        await client.query('COMMIT')
        applied.push(f)
      } catch (e) {
        await client.query('ROLLBACK')
        throw new Error(`migration ${f} failed: ${(e as Error).message}`)
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(7291)').catch(() => {})
    await client.end()
  }
  return applied
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL
  if (!url) { console.error('DATABASE_URL is required'); process.exit(1) }
  migrate(url).then((a) => console.log(a.length ? `applied: ${a.join(', ')}` : 'up to date')).catch((e) => { console.error(e.message); process.exit(1) })
}
