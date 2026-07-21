import { GENERATED_BANNER, type AppModel, type Entity, type FileWrite, type Field, type SmokeCheck } from '../model'

/**
 * Curated templates for the TypeScript profile. They generate a dependency-free Node HTTP app (node:http, node:test)
 * so that install, typecheck, build, test and boot can run offline inside the throwaway sandbox workspace.
 * Generated sources avoid template literals so the generator stays easy to read.
 */

const hdr = `// ${GENERATED_BANNER}\n`
const j = (v: unknown) => JSON.stringify(v)
const q = (s: string) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"

export interface Decisions { storage: 'file' | 'memory'; id_format: 'uuid' | 'sequence'; api_prefix: string; auth: string; error_format: string; stack: string }

export const ANCHOR_IMPORTS = '// ANVIL:IMPORTS'
export const ANCHOR_ROUTES = '  // ANVIL:ROUTES'

export function scaffoldFiles(m: AppModel): FileWrite[] {
  const f = (path: string, content: string): FileWrite => ({ path, op: 'add', content })
  return [
    f('package.json', j({ name: m.slug.replace(/_/g, '-') || 'app', version: '0.1.0', private: true, type: 'module', description: m.summary, scripts: { build: 'tsc -p tsconfig.json', start: 'node dist/src/server.js', test: 'node --test dist/test' }, engines: { node: '>=20' } }, ) + '\n'),
    f('tsconfig.json', j({ compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noUncheckedIndexedAccess: true, outDir: 'dist', rootDir: '.', skipLibCheck: true, types: ['node'], sourceMap: false }, include: ['src', 'test'] }) + '\n'),
    f('.gitignore', 'node_modules/\ndist/\ndata/\n.env\n'),
    f('MACHINE_GENERATED.md', '# Machine-generated code\n\n' + GENERATED_BANNER + '\n\nThis repository was produced by Anvil from a specification. Read it before you run or deploy it.\n'),
    f('README.md', '# ' + m.name + '\n\n> ' + GENERATED_BANNER + '\n\n' + m.summary + '\n\n## Run\n\n```\nnpm run build\nPORT=3000 npm start\nnpm test\n```\n'),
    f('src/config.ts', hdr + "export interface Config { port: number; dataFile: string | null }\n\nexport function loadConfig(env: Record<string, string | undefined> = process.env): Config {\n  return { port: Number(env.PORT ?? 3000), dataFile: null }\n}\n"),
    f('src/context.ts', hdr + "import type { Config } from './config.js'\n\n/** Per-server state shared by route modules. */\nexport interface AppContext { config: Config; data: Record<string, unknown> }\n"),
    f('src/router.ts', ROUTER),
    f('src/routes/index.ts', hdr + "import type { Router } from '../router.js'\n" + ANCHOR_IMPORTS + '\n\nexport function registerRoutes(r: Router): void {\n  void r\n' + ANCHOR_ROUTES + '\n}\n'),
    f('src/server.ts', SERVER),
    f('test/helpers.ts', HELPERS),
    f('test/health.test.ts', hdr + "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { startApp, api } from './helpers.js'\n\ntest('R-0 health endpoint answers ok', async () => {\n  const app = await startApp()\n  try {\n    const r = await api(app.base, 'GET', '/healthz')\n    assert.equal(r.status, 200)\n    assert.deepEqual(r.json, { status: 'ok' })\n  } finally { await app.close() }\n})\n"),
    f('public/.gitkeep', ''),
  ]
}

const ROUTER = hdr + `import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AppContext } from './context.js'

export class HttpError extends Error {
  constructor(public status: number, message: string, public fields?: Record<string, string>) { super(message) }
}

export interface Ctx { req: IncomingMessage; params: Record<string, string>; query: URLSearchParams; body: unknown; app: AppContext; user?: { id: string; email: string } }
export interface Reply { status: number; body?: unknown; text?: string; headers?: Record<string, string> }
export type Handler = (ctx: Ctx) => Reply | Promise<Reply>
export type Middleware = (ctx: Ctx, path: string) => void | Promise<void>

const MAX_BODY = 100 * 1024

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > MAX_BODY) throw new HttpError(413, 'Request body too large')
    chunks.push(c as Buffer)
  }
  if (!chunks.length) return undefined
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new HttpError(400, 'Malformed JSON') }
}

export class Router {
  private routes: { method: string; parts: string[]; handler: Handler }[] = []
  private middleware: Middleware[] = []
  constructor(public app: AppContext) {}
  use(mw: Middleware): void { this.middleware.push(mw) }
  add(method: string, pattern: string, handler: Handler): void { this.routes.push({ method, parts: pattern.split('/').filter(Boolean), handler }) }
  get(p: string, h: Handler): void { this.add('GET', p, h) }
  post(p: string, h: Handler): void { this.add('POST', p, h) }
  put(p: string, h: Handler): void { this.add('PUT', p, h) }
  delete(p: string, h: Handler): void { this.add('DELETE', p, h) }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://local')
    const segs = url.pathname.split('/').filter(Boolean)
    const route = this.routes.find((r) => r.method === req.method && r.parts.length === segs.length && r.parts.every((p, i) => p.startsWith(':') || p === segs[i]))
    if (!route && !url.pathname.startsWith('/api/')) return false
    const params: Record<string, string> = {}
    route?.parts.forEach((p, i) => { if (p.startsWith(':')) params[p.slice(1)] = decodeURIComponent(segs[i]!) })
    const ctx: Ctx = { req, params, query: url.searchParams, body: undefined, app: this.app }
    try {
      for (const mw of this.middleware) await mw(ctx, url.pathname)
      if (!route) throw new HttpError(404, 'Not found')
      if (req.method === 'POST' || req.method === 'PUT') ctx.body = await readBody(req)
      const reply = await route.handler(ctx)
      send(res, reply)
    } catch (e) {
      if (e instanceof HttpError) send(res, { status: e.status, body: { error: e.message, fields: e.fields } })
      else { console.error(e); send(res, { status: 500, body: { error: 'Internal error' } }) }
    }
    return true
  }
}

export function send(res: ServerResponse, r: Reply): void {
  const headers: Record<string, string> = { 'x-content-type-options': 'nosniff', ...(r.headers ?? {}) }
  if (r.text !== undefined) {
    headers['content-type'] ??= 'text/plain; charset=utf-8'
    res.writeHead(r.status, headers); res.end(r.text); return
  }
  if (r.body === undefined) { res.writeHead(r.status, headers); res.end(); return }
  headers['content-type'] = 'application/json; charset=utf-8'
  res.writeHead(r.status, headers); res.end(JSON.stringify(r.body))
}
`

const SERVER = hdr + `import { createServer, type Server } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { loadConfig, type Config } from './config.js'
import { Router, send } from './router.js'
import { registerRoutes } from './routes/index.js'

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }

export function buildServer(config: Config = loadConfig()): Server {
  const router = new Router({ config, data: {} })
  router.get('/healthz', () => ({ status: 200, body: { status: 'ok' } }))
  registerRoutes(router)
  return createServer(async (req, res) => {
    if (await router.handle(req, res)) return
    const name = new URL(req.url ?? '/', 'http://local').pathname
    const file = name === '/' ? 'index.html' : name.slice(1)
    if (req.method === 'GET' && /^[A-Za-z0-9_-]+\\.(html|js|css)$/.test(file)) {
      try {
        const body = await readFile(new URL('../../public/' + file, import.meta.url))
        send(res, { status: 200, text: body.toString('utf8'), headers: { 'content-type': TYPES[file.slice(file.lastIndexOf('.'))] ?? 'text/plain' } })
        return
      } catch { /* fall through to 404 */ }
    }
    send(res, { status: 404, body: { error: 'Not found' } })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig()
  buildServer(config).listen(config.port, '127.0.0.1', () => console.log('listening on ' + config.port))
}
`

const HELPERS = hdr + `import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { buildServer } from '../src/server.js'
import { loadConfig } from '../src/config.js'

export async function startApp(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'anvil-app-'))
  const server = buildServer(loadConfig({ PORT: '0', DATA_FILE: join(dir, 'db.json'), ...env }))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  return { base, close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections() }) }
}

export async function api(base: string, method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers['authorization'] = 'Bearer ' + token
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
  const text = await res.text()
  let json: unknown
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, json: json as any, text }
}
`

// ---- architecture task ----------------------------------------------------------------------------------------

const fieldDef = (x: Field) => '{ name: ' + q(x.name) + ", type: '" + x.type + "', required: " + x.required + (x.enum ? ', enum: ' + j(x.enum) : '') + ' }'

export function architectureFiles(m: AppModel, d: Decisions, reqLines: string[]): FileWrite[] {
  const fields = m.entities.map((e) => '  ' + q(e.name) + ': [' + e.fields.map(fieldDef).join(', ') + '],').join('\n')
  const contracts = hdr + "export const API_PREFIX = " + q(d.api_prefix) + "\n\nexport interface FieldDef { name: string; type: 'string' | 'number' | 'date' | 'boolean' | 'enum'; required: boolean; enum?: string[] }\n\n/** Entity field definitions: the single source for validation, CSV columns and the UI. */\nexport const FIELDS: Record<string, FieldDef[]> = {\n" + fields + "\n}\n\nexport const ENTITIES = " + j(m.entities.map((e) => ({ name: e.name, plural: e.plural, label: e.label, pluralLabel: e.pluralLabel }))) + " as const\n\nexport const CURRENCY = " + (m.currency ? q(m.currency) : 'null') + "\n"
  const doc = '# Architecture\n\n> ' + GENERATED_BANNER + '\n\n## Decisions\n\n' + Object.entries(d).map(([k, v]) => '- **' + k + '**: ' + v).join('\n') + '\n\n## Modules\n\n- `src/router.ts`: minimal router, JSON bodies capped at 100 KiB.\n- `src/store.ts`, `src/crud.ts`: collection store (' + d.storage + ') and generic CRUD routes.\n- `src/routes/<entity>.ts`: one module per entity.\n' + (d.auth === 'token' ? '- `src/auth.ts`: register, login and bearer-token middleware.\n' : '') + '\n## Requirements\n\n' + reqLines.map((l) => '- ' + l).join('\n') + '\n'
  return [{ path: 'src/contracts.ts', op: 'add', content: contracts }, { path: 'docs/ARCHITECTURE.md', op: 'add', content: doc }]
}

// ---- data task ----------------------------------------------------------------------------------------------------

export function dataFiles(m: AppModel, d: Decisions, opts: { flawBootEnv: boolean; currentConfig: string }): FileWrite[] {
  void m
  const dataFileExpr = d.storage === 'file'
    ? (opts.flawBootEnv ? "requireEnv(env, 'DATA_FILE')" : "env.DATA_FILE ?? 'data/db.json'")
    : 'null'
  const config = hdr + "export interface Config { port: number; dataFile: string | null }\n\n" + (opts.flawBootEnv && d.storage === 'file' ? "function requireEnv(env: Record<string, string | undefined>, name: string): string {\n  const v = env[name]\n  if (!v) throw new Error('Missing required environment variable ' + name)\n  return v\n}\n\n" : '') + "export function loadConfig(env: Record<string, string | undefined> = process.env): Config {\n  return { port: Number(env.PORT ?? 3000), dataFile: " + dataFileExpr + " }\n}\n"
  void opts.currentConfig
  const idExpr = d.id_format === 'sequence' ? 'String(++this.seq)' : 'randomUUID()'
  const store = hdr + "import { randomUUID } from 'node:crypto'\nimport { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'\nimport { dirname } from 'node:path'\nimport type { AppContext } from './context.js'\n\nexport type Row = Record<string, unknown> & { id: string }\n\n" +
    "/** Named collections, optionally persisted to one JSON file. */\nexport class Store {\n  private tables = new Map<string, Row[]>()\n  private seq = 0\n  constructor(private file: string | null) {\n    if (file && existsSync(file)) {\n      const raw = JSON.parse(readFileSync(file, 'utf8')) as { seq?: number; tables?: Record<string, Row[]> }\n      this.seq = raw.seq ?? 0\n      for (const [k, v] of Object.entries(raw.tables ?? {})) this.tables.set(k, v)\n    }\n  }\n" +
    "  private table(name: string): Row[] { let t = this.tables.get(name); if (!t) { t = []; this.tables.set(name, t) } return t }\n  private save(): void {\n    if (!this.file) return\n    mkdirSync(dirname(this.file), { recursive: true })\n    writeFileSync(this.file, JSON.stringify({ seq: this.seq, tables: Object.fromEntries(this.tables) }))\n  }\n" +
    "  list(name: string): Row[] { return [...this.table(name)] }\n  get(name: string, id: string): Row | undefined { return this.table(name).find((r) => r.id === id) }\n  create(name: string, value: Record<string, unknown>): Row {\n    const row: Row = { ...value, id: " + idExpr + " }\n    this.table(name).push(row); this.save(); return row\n  }\n" +
    "  update(name: string, id: string, value: Record<string, unknown>): Row | undefined {\n    const t = this.table(name)\n    const i = t.findIndex((r) => r.id === id)\n    if (i < 0) return undefined\n    const row: Row = { ...value, id }\n    t[i] = row; this.save(); return row\n  }\n  remove(name: string, id: string): boolean {\n    const t = this.table(name)\n    const i = t.findIndex((r) => r.id === id)\n    if (i < 0) return false\n    t.splice(i, 1); this.save(); return true\n  }\n}\n\n" +
    "export function getStore(app: AppContext): Store {\n  return (app.data.store ??= new Store(app.config.dataFile)) as Store\n}\n"
  const crud = hdr + "import { HttpError, type Router } from './router.js'\nimport { API_PREFIX, FIELDS, type FieldDef } from './contracts.js'\nimport { getStore } from './store.js'\n\n" +
    "const DATE = /^\\d{4}-\\d{2}-\\d{2}$/\n\nexport function validate(fields: FieldDef[], body: unknown): Record<string, unknown> {\n  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(422, 'Expected a JSON object', { body: 'object required' })\n  const src = body as Record<string, unknown>\n  const out: Record<string, unknown> = {}\n  const errors: Record<string, string> = {}\n  for (const f of fields) {\n    const v = src[f.name]\n    if (v === undefined || v === null || v === '') { if (f.required) errors[f.name] = 'required'; continue }\n" +
    "    if (f.type === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) errors[f.name] = 'must be a number'\n    else if (f.type === 'boolean' && typeof v !== 'boolean') errors[f.name] = 'must be true or false'\n    else if (f.type === 'date' && (typeof v !== 'string' || !DATE.test(v))) errors[f.name] = 'must be YYYY-MM-DD'\n    else if (f.type === 'enum' && !(f.enum ?? []).includes(String(v))) errors[f.name] = 'must be one of ' + (f.enum ?? []).join(', ')\n    else if (f.type === 'string' && (typeof v !== 'string' || v.length > 2000)) errors[f.name] = 'must be text up to 2000 characters'\n    else out[f.name] = v\n  }\n  if (Object.keys(errors).length) throw new HttpError(422, 'Validation failed', errors)\n  return out\n}\n\n" +
    "/** Standard list, create, read, update and delete routes for one entity. */\nexport function registerCrud(r: Router, name: string, plural: string, fields: FieldDef[] = FIELDS[name] ?? []): void {\n  const base = API_PREFIX + '/' + plural\n  const store = () => getStore(r.app)\n" +
    "  r.get(base, (ctx) => {\n    const term = ctx.query.get('q')?.toLowerCase()\n    const rows = store().list(name).filter((row) => !term || JSON.stringify(row).toLowerCase().includes(term))\n    return { status: 200, body: rows }\n  })\n" +
    "  r.post(base, (ctx) => ({ status: 201, body: store().create(name, validate(fields, ctx.body)) }))\n  r.get(base + '/:id', (ctx) => {\n    const row = store().get(name, ctx.params.id!)\n    if (!row) throw new HttpError(404, 'Not found')\n    return { status: 200, body: row }\n  })\n  r.put(base + '/:id', (ctx) => {\n    const row = store().update(name, ctx.params.id!, validate(fields, ctx.body))\n    if (!row) throw new HttpError(404, 'Not found')\n    return { status: 200, body: row }\n  })\n  r.delete(base + '/:id', (ctx) => {\n    if (!store().remove(name, ctx.params.id!)) throw new HttpError(404, 'Not found')\n    return { status: 204 }\n  })\n}\n"
  const test = hdr + "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { Store } from '../src/store.js'\nimport { validate } from '../src/crud.js'\nimport { mkdtempSync, rmSync } from 'node:fs'\nimport { tmpdir } from 'node:os'\nimport { join } from 'node:path'\n\n" +
    "test('R-0 store creates, reads, updates and removes rows', () => {\n  const s = new Store(null)\n  const row = s.create('things', { name: 'a' })\n  assert.equal(s.get('things', row.id)?.name, 'a')\n  assert.equal(s.update('things', row.id, { name: 'b' })?.name, 'b')\n  assert.equal(s.remove('things', row.id), true)\n  assert.equal(s.get('things', row.id), undefined)\n})\n\n" +
    "test('R-0 store persists to its JSON file', () => {\n  const dir = mkdtempSync(join(tmpdir(), 'store-'))\n  const file = join(dir, 'db.json')\n  new Store(file).create('things', { name: 'kept' })\n  assert.equal(new Store(file).list('things')[0]?.name, 'kept')\n  rmSync(dir, { recursive: true, force: true })\n})\n\n" +
    "test('R-0 validate reports every bad field', () => {\n  assert.throws(() => validate([{ name: 'n', type: 'number', required: true }, { name: 's', type: 'string', required: true }], { n: 'x' }), (e: any) => e.status === 422 && Boolean(e.fields.n) && Boolean(e.fields.s))\n})\n"
  return [
    { path: 'src/config.ts', op: 'modify', content: config },
    { path: 'src/store.ts', op: 'add', content: store },
    { path: 'src/crud.ts', op: 'add', content: crud },
    { path: 'test/store.test.ts', op: 'add', content: test },
  ]
}

// ---- auth -----------------------------------------------------------------------------------------------------------

export function authFiles(): FileWrite[] {
  const auth = hdr + "import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'\nimport { HttpError, type Router } from './router.js'\nimport { getStore } from './store.js'\n\n" +
    "const SECRET = randomBytes(32)\nconst TTL_MS = 12 * 3600_000\n\nfunction hash(password: string, salt: string): string { return scryptSync(password, salt, 32).toString('hex') }\n\nfunction sign(userId: string): string {\n  const exp = String(Date.now() + TTL_MS)\n  const body = userId + '.' + exp\n  return body + '.' + createHmac('sha256', SECRET).update(body).digest('hex')\n}\n\n" +
    "export function verifyToken(token: string): string | null {\n  const [id, exp, sig] = token.split('.')\n  if (!id || !exp || !sig) return null\n  const want = createHmac('sha256', SECRET).update(id + '.' + exp).digest()\n  const got = Buffer.from(sig, 'hex')\n  if (got.length !== want.length || !timingSafeEqual(got, want)) return null\n  return Number(exp) > Date.now() ? id : null\n}\n\n" +
    "function credentials(body: unknown): { email: string; password: string } {\n  const b = (body ?? {}) as Record<string, unknown>\n  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : ''\n  const password = typeof b.password === 'string' ? b.password : ''\n  if (!/^[^\\s@]+@[^\\s@]+$/.test(email)) throw new HttpError(422, 'Validation failed', { email: 'must be an email address' })\n  if (password.length < 10) throw new HttpError(422, 'Validation failed', { password: 'use at least 10 characters' })\n  return { email, password }\n}\n\n" +
    "export function registerAuth(r: Router): void {\n  r.use((ctx, path) => {\n    if (!path.startsWith('/api/') || path.startsWith('/api/auth/')) return\n    const header = ctx.req.headers.authorization ?? ''\n    const id = header.startsWith('Bearer ') ? verifyToken(header.slice(7)) : null\n    if (!id) throw new HttpError(401, 'Authentication required')\n    ctx.user = { id, email: '' }\n  })\n" +
    "  r.post('/api/auth/register', (ctx) => {\n    const { email, password } = credentials(ctx.body)\n    const store = getStore(r.app)\n    if (store.list('users').some((u) => u.email === email)) throw new HttpError(409, 'Email already registered')\n    const salt = randomBytes(16).toString('hex')\n    const user = store.create('users', { email, salt, hash: hash(password, salt) })\n    return { status: 201, body: { token: sign(user.id), user: { id: user.id, email } } }\n  })\n" +
    "  r.post('/api/auth/login', (ctx) => {\n    const { email, password } = credentials(ctx.body)\n    const user = getStore(r.app).list('users').find((u) => u.email === email)\n    const ok = user ? timingSafeEqual(Buffer.from(hash(password, String(user.salt)), 'hex'), Buffer.from(String(user.hash), 'hex')) : false\n    if (!user || !ok) throw new HttpError(401, 'Email or password is not right')\n    return { status: 200, body: { token: sign(user.id), user: { id: user.id, email } } }\n  })\n}\n"
  const test = hdr + "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { startApp, api } from './helpers.js'\n\n" +
    "test('R-AUTH register then login returns a working token', async () => {\n  const app = await startApp()\n  try {\n    const reg = await api(app.base, 'POST', '/api/auth/register', { email: 'a@example.test', password: 'long-enough-pass' })\n    assert.equal(reg.status, 201)\n    const dup = await api(app.base, 'POST', '/api/auth/register', { email: 'a@example.test', password: 'long-enough-pass' })\n    assert.equal(dup.status, 409)\n    const bad = await api(app.base, 'POST', '/api/auth/login', { email: 'a@example.test', password: 'wrong-password-1' })\n    assert.equal(bad.status, 401)\n    const ok = await api(app.base, 'POST', '/api/auth/login', { email: 'a@example.test', password: 'long-enough-pass' })\n    assert.equal(ok.status, 200)\n    assert.ok(ok.json.token)\n  } finally { await app.close() }\n})\n\n" +
    "test('R-AUTH protected routes need a bearer token', async () => {\n  const app = await startApp()\n  try { assert.equal((await api(app.base, 'GET', '/api/anything')).status, 401) } finally { await app.close() }\n})\n"
  return [{ path: 'src/auth.ts', op: 'add', content: auth }, { path: 'test/auth.test.ts', op: 'add', content: test }]
}

// ---- entity tasks ------------------------------------------------------------------------------------------------

const Cap = (s: string) => s.replace(/(^|_)(\w)/g, (_, __, c: string) => c.toUpperCase())

export const entityRegisterName = (e: Entity) => 'register' + Cap(e.plural)

export function entityFiles(m: AppModel, e: Entity, reqRef: string, opts: { flawDebugLog: boolean }): FileWrite[] {
  const route = hdr + "import type { Router } from '../router.js'\nimport { registerCrud } from '../crud.js'\n\n/** " + e.pluralLabel + ": " + reqRef + ". */\nexport function " + entityRegisterName(e) + "(r: Router): void {\n" +
    (opts.flawDebugLog ? "  console.log('DEBUG registering " + e.plural + "')\n" : '') + "  registerCrud(r, " + q(e.name) + ", " + q(e.plural) + ")\n}\n"
  void m
  return [{ path: 'src/routes/' + e.name + '.ts', op: 'add', content: route }]
}

export function entityTest(m: AppModel, e: Entity, reqRef: string): FileWrite {
  const body = Object.fromEntries(e.fields.map((x) => [x.name, x.sample]))
  const authLine = m.auth === 'token' ? "    const reg = await api(app.base, 'POST', '/api/auth/register', { email: 'e@example.test', password: 'long-enough-pass' })\n    const token: string = reg.json.token\n" : "    const token = undefined\n"
  const t = hdr + "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { startApp, api } from './helpers.js'\n\n" +
    "const BODY = " + j(body) + "\n\n" +
    "test('" + reqRef + " " + e.name + " create, read, update, delete', async () => {\n  const app = await startApp()\n  try {\n" + authLine +
    "    const created = await api(app.base, 'POST', '/api/" + e.plural + "', BODY, token)\n    assert.equal(created.status, 201)\n    const id: string = created.json.id\n    assert.equal((await api(app.base, 'GET', '/api/" + e.plural + "/' + id, undefined, token)).status, 200)\n    assert.equal((await api(app.base, 'PUT', '/api/" + e.plural + "/' + id, BODY, token)).status, 200)\n    assert.equal((await api(app.base, 'DELETE', '/api/" + e.plural + "/' + id, undefined, token)).status, 204)\n    assert.equal((await api(app.base, 'GET', '/api/" + e.plural + "/' + id, undefined, token)).status, 404)\n  } finally { await app.close() }\n})\n\n" +
    "test('" + reqRef + " " + e.name + " rejects missing required fields', async () => {\n  const app = await startApp()\n  try {\n" + authLine + "    const r = await api(app.base, 'POST', '/api/" + e.plural + "', {}, token)\n    assert.equal(r.status, 422)\n    assert.ok(r.json.fields)\n  } finally { await app.close() }\n})\n"
  return { path: 'test/' + e.name + '.test.ts', op: 'add', content: t }
}

// ---- csv ---------------------------------------------------------------------------------------------------------------

export function csvFiles(m: AppModel): FileWrite[] {
  const csv = hdr + "/** Quote a cell; cells that start like a spreadsheet formula are prefixed so they stay text. */\nexport function cell(v: unknown): string {\n  let s = v === undefined || v === null ? '' : String(v)\n  if (/^[=+\\-@\\t\\r]/.test(s)) s = \"'\" + s\n  return /[\",\\n\\r]/.test(s) ? '\"' + s.replace(/\"/g, '\"\"') + '\"' : s\n}\n\nexport function toCsv(columns: string[], rows: Record<string, unknown>[]): string {\n  return [columns.map(cell).join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\\n') + '\\n'\n}\n"
  const routes = hdr + "import type { Router } from '../router.js'\nimport { toCsv } from '../csv.js'\nimport { getStore } from '../store.js'\nimport { FIELDS } from '../contracts.js'\n\nconst EXPORTS: { name: string; plural: string }[] = " + j(m.csvExport.map((n) => { const e = m.entities.find((x) => x.name === n)!; return { name: e.name, plural: e.plural } })) + "\n\nexport function registerCsv(r: Router): void {\n  for (const { name, plural } of EXPORTS) {\n    r.get('/api/' + plural + '.csv', () => {\n      const columns = (FIELDS[name] ?? []).map((f) => f.name)\n      return { status: 200, text: toCsv(['id', ...columns], getStore(r.app).list(name)), headers: { 'content-type': 'text/csv; charset=utf-8' } }\n    })\n  }\n}\n"
  const test = hdr + "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { cell, toCsv } from '../src/csv.js'\n\ntest('R-CSV cells with commas and quotes are quoted', () => { assert.equal(cell('a,\"b\"'), '\"a,\"\"b\"\"\"') })\ntest('R-CSV formula-looking cells are neutralised', () => { assert.equal(cell('=SUM(A1)'), \"'=SUM(A1)\") })\ntest('R-CSV header row comes first', () => { assert.equal(toCsv(['a', 'b'], [{ a: 1, b: 2 }]), 'a,b\\n1,2\\n') })\n"
  return [{ path: 'src/csv.ts', op: 'add', content: csv }, { path: 'src/routes/csv.ts', op: 'add', content: routes }, { path: 'test/csv.test.ts', op: 'add', content: test }]
}

// ---- routes index (wire task) -----------------------------------------------------------------------------------------------

export function registrations(m: AppModel): { imports: string[]; calls: string[] } {
  const imports: string[] = [], calls: string[] = []
  if (m.auth === 'token') { imports.push("import { registerAuth } from '../auth.js'"); calls.push('  registerAuth(r)') }
  for (const e of m.entities) { imports.push('import { ' + entityRegisterName(e) + " } from './" + e.name + ".js'"); calls.push('  ' + entityRegisterName(e) + '(r)') }
  if (m.csvExport.length) { imports.push("import { registerCsv } from './csv.js'"); calls.push('  registerCsv(r)') }
  return { imports, calls }
}

export function routesIndex(m: AppModel): FileWrite {
  const { imports, calls } = registrations(m)
  return { path: 'src/routes/index.ts', op: 'modify', content: hdr + "import type { Router } from '../router.js'\n" + imports.join('\n') + '\n' + ANCHOR_IMPORTS + '\n\nexport function registerRoutes(r: Router): void {\n' + calls.join('\n') + '\n' + ANCHOR_ROUTES + '\n}\n' }
}

/** Insert lines after an anchor line of an existing file (what an implementer does when it edits a shared registry). */
export function insertAtAnchors(content: string, imports: string[], calls: string[]): string {
  return content
    .replace(ANCHOR_IMPORTS, imports.join('\n') + '\n' + ANCHOR_IMPORTS)
    .replace(ANCHOR_ROUTES, calls.join('\n') + '\n' + ANCHOR_ROUTES)
}

// ---- frontend ---------------------------------------------------------------------------------------------------------------

export function frontendFiles(m: AppModel): FileWrite[] {
  const html = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + m.name.replace(/[<>&]/g, '') + '</title>\n<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;color:#1b1d22;background:#f7f6f2}header,main{max-width:960px;margin:0 auto;padding:16px}.banner{background:#1b1d22;color:#f7f6f2;padding:8px 16px;font-size:14px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #d8d5cb;padding:6px 8px;text-align:left}input,select,button{font:inherit;padding:6px 8px;margin:2px}fieldset{border:1px solid #d8d5cb;margin:16px 0}</style></head>\n<body><div class="banner">' + GENERATED_BANNER + '</div><header><h1>' + m.name.replace(/[<>&]/g, '') + '</h1></header><main id="app"></main><script src="/app.js"></script></body></html>\n'
  const js = "// " + GENERATED_BANNER + "\n'use strict'\nconst ENTITIES = " + j(m.entities.map((e) => ({ name: e.name, plural: e.plural, label: e.pluralLabel, fields: e.fields.map((x) => ({ name: x.name, type: x.type, enum: x.enum })) }))) + "\nconst AUTH = " + (m.auth === 'token') + "\nconst CSV = " + j(m.csvExport.map((n) => m.entities.find((e) => e.name === n)!.plural)) + "\nconst CURRENCY = " + (m.currency ? q(m.currency) : 'null') + "\nlet token = sessionStorage.getItem('token') || ''\nconst root = document.getElementById('app')\n\n" +
    "function el(tag, attrs, ...kids) {\n  const n = document.createElement(tag)\n  for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v)\n  for (const kid of kids) n.append(kid)\n  return n\n}\n\nasync function call(method, path, body) {\n  const res = await fetch(path, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body ? JSON.stringify(body) : undefined })\n  const text = await res.text()\n  return { status: res.status, json: text ? JSON.parse(text) : null }\n}\n\n" +
    "function loginView() {\n  const email = el('input', { type: 'email', placeholder: 'Email', required: '' })\n  const password = el('input', { type: 'password', placeholder: 'Password (10+ characters)', required: '' })\n  const msg = el('p', { role: 'alert' })\n  const go = (path) => async (ev) => {\n    ev.preventDefault()\n    const r = await call('POST', path, { email: email.value, password: password.value })\n    if (r.status >= 400) { msg.textContent = r.json && r.json.error ? r.json.error : 'Failed'; return }\n    token = r.json.token; sessionStorage.setItem('token', token); render()\n  }\n  const form = el('form', {}, email, password, el('button', { type: 'submit' }, 'Log in'))\n  form.addEventListener('submit', go('/api/auth/login'))\n  const reg = el('button', { type: 'button' }, 'Register')\n  reg.addEventListener('click', go('/api/auth/register'))\n  form.append(reg)\n  return el('section', {}, el('h2', {}, 'Sign in'), form, msg)\n}\n\n" +
    "async function entityView(e) {\n  const list = await call('GET', '/api/' + e.plural)\n  if (list.status === 401) { token = ''; sessionStorage.removeItem('token'); return loginView() }\n  const head = el('tr', {}, ...e.fields.map((f) => el('th', {}, f.name + (f.name === 'amount' && CURRENCY ? ' (' + CURRENCY + ')' : ''))), el('th', {}, ''))\n  const body = (list.json || []).map((row) => {\n    const del = el('button', { type: 'button' }, 'Delete')\n    del.addEventListener('click', async () => { await call('DELETE', '/api/' + e.plural + '/' + row.id); render() })\n    return el('tr', {}, ...e.fields.map((f) => el('td', {}, String(row[f.name] === undefined ? '' : row[f.name]))), el('td', {}, del))\n  })\n  const inputs = e.fields.map((f) => f.type === 'enum' ? el('select', { name: f.name }, ...f.enum.map((o) => el('option', {}, o))) : el('input', { name: f.name, placeholder: f.name, type: f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text', step: 'any' }))\n  const form = el('form', {}, ...inputs, el('button', { type: 'submit' }, 'Add ' + e.name))\n  const err = el('p', { role: 'alert' })\n  form.addEventListener('submit', async (ev) => {\n    ev.preventDefault()\n    const data = {}\n    inputs.forEach((i, ix) => { const f = e.fields[ix]; if (i.value === '') return; data[f.name] = f.type === 'number' ? Number(i.value) : f.type === 'boolean' ? i.value === 'true' : i.value })\n    const r = await call('POST', '/api/' + e.plural, data)\n    if (r.status >= 400) { err.textContent = JSON.stringify(r.json.fields || r.json.error); return }\n    render()\n  })\n  const csv = CSV.includes(e.plural) ? el('p', {}, el('a', { href: '/api/' + e.plural + '.csv' }, 'Export CSV')) : el('span', {})\n  return el('section', {}, el('h2', {}, e.label), el('table', {}, el('thead', {}, head), el('tbody', {}, ...body)), form, err, csv)\n}\n\n" +
    "async function render() {\n  root.replaceChildren()\n  if (AUTH && !token) { root.append(loginView()); return }\n  for (const e of ENTITIES) { const v = await entityView(e); root.append(v) }\n}\nrender()\n"
  return [{ path: 'public/index.html', op: 'add', content: html }, { path: 'public/app.js', op: 'add', content: js }]
}

// ---- acceptance tests -----------------------------------------------------------------------------------------------------------

export function acceptanceFiles(checks: { ref: string; text: string; check: SmokeCheck }[]): FileWrite[] {
  const t = hdr + "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { startApp, api } from './helpers.js'\n\ninterface Step { method: string; path: string; body?: unknown; auth?: boolean; expectStatus: number; expectJson?: Record<string, unknown>; expectText?: string; save?: Record<string, string> }\n\n" +
    "function dig(v: any, path: string): unknown { return path.split('.').reduce((a, k) => (a === undefined || a === null ? undefined : a[k]), v) }\nfunction fill(s: string, vars: Record<string, string>): string { return s.replace(/\\{\\{(\\w+)\\}\\}/g, (_, k: string) => vars[k] ?? '') }\n\n" +
    "async function run(steps: Step[]): Promise<void> {\n  const app = await startApp()\n  const vars: Record<string, string> = { uniq: Math.random().toString(36).slice(2, 10) }\n  try {\n    for (const s of steps) {\n      const r = await api(app.base, s.method, fill(s.path, vars), s.body === undefined ? undefined : JSON.parse(fill(JSON.stringify(s.body), vars)), s.auth ? vars.token : undefined)\n      assert.equal(r.status, s.expectStatus, s.method + ' ' + s.path)\n      for (const [k, v] of Object.entries(s.expectJson ?? {})) assert.deepEqual(dig(r.json, k), v)\n      if (s.expectText) assert.ok(r.text.includes(s.expectText))\n      for (const [name, p] of Object.entries(s.save ?? {})) vars[name] = String(dig(r.json, p))\n    }\n  } finally { await app.close() }\n}\n\n" +
    checks.map((c) => "test(" + q(c.ref + ' ' + c.text) + ", () => run(" + j(c.check.steps) + " as Step[]))").join('\n') + '\n'
  return [{ path: 'test/acceptance.test.ts', op: 'add', content: t }]
}
