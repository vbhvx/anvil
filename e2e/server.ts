import { spawn } from 'node:child_process'
import { migrate } from '../scripts/migrate'
import pg from 'pg'

/** Starts `next start` against the scratch database (reset first). Never touches any other database. */
const user = process.env.USER ?? 'postgres'
// Its own scratch database, created on first use, so unit and integration tests can run at the same time.
const admin = new pg.Client({ connectionString: `postgresql://${user}@localhost:5432/postgres` })
await admin.connect()
if (!(await admin.query(`SELECT 1 FROM pg_database WHERE datname='build_anvil_e2e'`)).rowCount) await admin.query('CREATE DATABASE build_anvil_e2e')
await admin.end()
const url = process.env.E2E_DATABASE_URL ?? `postgresql://${user}@localhost:5432/build_anvil_e2e`
const port = process.env.E2E_PORT ?? '3910'
const c = new pg.Client({ connectionString: url })
await c.connect()
await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
await c.end()
await migrate(url)
const child = spawn('npx', ['next', 'start', '-p', port, '-H', '127.0.0.1'], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url, APP_URL: `http://127.0.0.1:${port}`, SESSION_PEPPER: 'e2e-pepper-0123456789abcdef0123456789abcdef', ENCRYPTION_KEY: 'e2e-encryption-key-0123456789abcdef0123', ANVIL_ROOT: process.cwd(), NODE_ENV: 'production', DEV_MAIL: '1', PREVIEW_PORT: '0' },
})
const stop = () => child.kill('SIGTERM')
process.on('SIGTERM', stop); process.on('SIGINT', stop)
child.on('exit', (code) => process.exit(code ?? 0))
