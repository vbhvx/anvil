import pg from 'pg'
import { env } from './env'

// bigint -> number (event sequence numbers stay far below 2^53).
pg.types.setTypeParser(20, (v) => Number(v))

type G = typeof globalThis & { __anvilPool?: pg.Pool }
const g = globalThis as G

export function pool(): pg.Pool {
  g.__anvilPool ??= new pg.Pool({ connectionString: env().DATABASE_URL, max: 12, idleTimeoutMillis: 20_000 })
  return g.__anvilPool
}

export interface Tx {
  query<R extends pg.QueryResultRow = any>(text: string, params?: unknown[]): Promise<pg.QueryResult<R>>
  rows<R extends pg.QueryResultRow = any>(text: string, params?: unknown[]): Promise<R[]>
  one<R extends pg.QueryResultRow = any>(text: string, params?: unknown[]): Promise<R | undefined>
  /** Run a failing statement without poisoning the transaction (savepoint). */
  attempt<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: any }>
}

export interface TxOptions { readOnly?: boolean; statementTimeoutMs?: number }

function wrap(client: pg.PoolClient): Tx {
  let sp = 0
  const tx: Tx = {
    query: (text, params) => client.query(text, params as any[]),
    rows: async (text, params) => (await client.query(text, params as any[])).rows,
    one: async (text, params) => (await client.query(text, params as any[])).rows[0],
    attempt: async (fn) => {
      const name = `sp_${++sp}`
      await client.query(`SAVEPOINT ${name}`)
      try {
        const value = await fn()
        await client.query(`RELEASE SAVEPOINT ${name}`)
        return { ok: true, value }
      } catch (error) {
        await client.query(`ROLLBACK TO SAVEPOINT ${name}`)
        return { ok: false, error }
      }
    },
  }
  return tx
}

/**
 * One transaction. `beforeCommit` runs after fn and right before COMMIT; the engine's fault-injection hook uses it
 * to prove that a crash at the worst moment leaves no partial state.
 */
export async function withTx<T>(fn: (tx: Tx) => Promise<T>, opts: TxOptions = {}, beforeCommit?: () => Promise<void> | void): Promise<T> {
  const client = await pool().connect()
  try {
    await client.query(`BEGIN${opts.readOnly ? ' READ ONLY' : ''}`)
    await client.query(`SET LOCAL statement_timeout = ${Math.floor(opts.statementTimeoutMs ?? 8000)}`)
    const out = await fn(wrap(client))
    if (beforeCommit) await beforeCommit()
    await client.query('COMMIT')
    return out
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

/** The pool seen through the Tx interface, for code that runs inside or outside a transaction. */
export const poolTx: Tx = {
  query: (text, params) => pool().query(text, params as any[]),
  rows: async (text, params) => (await pool().query(text, params as any[])).rows,
  one: async (text, params) => (await pool().query(text, params as any[])).rows[0],
  attempt: async (fn) => { try { return { ok: true, value: await fn() } } catch (error) { return { ok: false, error } } },
}

/** Single statement outside an explicit transaction. */
export const q = {
  rows: async <R extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) => (await pool().query<R>(text, params as any[])).rows,
  one: async <R extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) => (await pool().query<R>(text, params as any[])).rows[0],
  exec: async (text: string, params: unknown[] = []) => pool().query(text, params as any[]),
}

export async function closePool() {
  await g.__anvilPool?.end()
  g.__anvilPool = undefined
}

