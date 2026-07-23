import pg from 'pg'
import { migrate } from '../scripts/migrate'

/** Resets the scratch database (schema dropped and re-created) and migrates it. Only ever touches the URL below. */
export default async function setup() {
  const user = process.env.USER ?? 'postgres'
  const url = process.env.TEST_DATABASE_URL ?? `postgresql://${user}@localhost:5432/build_anvil`
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
  await c.end()
  await migrate(url)
}
