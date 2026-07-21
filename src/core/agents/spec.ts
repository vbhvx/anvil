import type { AppModel, Entity, Field, QuestionDraft, RequirementDraft, SmokeStep } from './model'

/**
 * Deterministic spec analysis used by the mock model provider. It reads a free-text spec (and the answers to the
 * clarifying questions) and produces an application model; every curated template downstream is a function of it.
 */

const f = (name: string, type: Field['type'], sample: Field['sample'], extra: Partial<Field> = {}): Field => ({ name, type, required: true, sample, ...extra })

const KNOWN: Record<string, () => Field[]> = {
  client: () => [f('name', 'string', 'Acme Ltd'), f('email', 'string', 'billing@acme.test'), f('company', 'string', 'Acme', { required: false })],
  customer: () => [f('name', 'string', 'Sam Customer'), f('email', 'string', 'sam@example.test'), f('phone', 'string', '555-0100', { required: false })],
  invoice: () => [f('number', 'string', 'INV-001'), f('client', 'string', 'Acme Ltd'), f('amount', 'number', 120), f('status', 'enum', 'draft', { enum: ['draft', 'sent', 'paid', 'overdue'] }), f('due_date', 'date', '2027-01-31', { required: false })],
  task: () => [f('title', 'string', 'Write the report'), f('done', 'boolean', false, { required: false }), f('due_date', 'date', '2027-02-01', { required: false })],
  todo: () => [f('title', 'string', 'Buy milk'), f('done', 'boolean', false, { required: false })],
  note: () => [f('title', 'string', 'Meeting notes'), f('body', 'string', 'Agenda and decisions', { required: false })],
  contact: () => [f('name', 'string', 'Jo Contact'), f('email', 'string', 'jo@example.test'), f('phone', 'string', '555-0111', { required: false })],
  product: () => [f('name', 'string', 'Widget'), f('price', 'number', 9.5), f('stock', 'number', 12, { required: false })],
  expense: () => [f('description', 'string', 'Train ticket'), f('amount', 'number', 42), f('category', 'string', 'travel', { required: false })],
  book: () => [f('title', 'string', 'Dune'), f('author', 'string', 'Frank Herbert'), f('read', 'boolean', false, { required: false })],
  post: () => [f('title', 'string', 'Hello'), f('body', 'string', 'First post'), f('published', 'boolean', false, { required: false })],
  event: () => [f('title', 'string', 'Launch day'), f('date', 'date', '2027-03-01'), f('place', 'string', 'Main hall', { required: false })],
  link: () => [f('url', 'string', 'https://example.test/a'), f('slug', 'string', 'abc123'), f('clicks', 'number', 0, { required: false })],
  recipe: () => [f('title', 'string', 'Pancakes'), f('ingredients', 'string', 'flour, milk, eggs'), f('minutes', 'number', 20, { required: false })],
  ticket: () => [f('subject', 'string', 'Cannot sign in'), f('status', 'enum', 'open', { enum: ['open', 'pending', 'closed'] }), f('priority', 'string', 'normal', { required: false })],
}
const GENERIC = () => [f('name', 'string', 'Sample'), f('description', 'string', 'A short description', { required: false })]

const FEATURE_WORDS = new Set(['login', 'logins', 'auth', 'authentication', 'csv', 'export', 'search', 'dashboard', 'reports', 'report', 'email', 'emails', 'reminders', 'reminder', 'roles', 'role', 'users', 'user', 'accounts', 'account', 'app', 'application', 'web', 'api', 'ui', 'the', 'a', 'an', 'with', 'and', 'or', 'for', 'of', 'to', 'simple', 'small', 'basic', 'tracker', 'manager', 'tool', 'it', 'them', 'their', 'data', 'items', 'records', 'sign', 'in', 'up', 'password', 'passwords', 'admin', 'permissions', 'notifications', 'sync', 'upload', 'file', 'files', 'page', 'pages', 'list', 'lists', 'view', 'edit', 'create', 'delete', 'update', 'read', 'pdf'])

export const singular = (w: string): string => {
  const x = w.toLowerCase().trim()
  if (/ies$/.test(x) && x.length > 4) return x.slice(0, -3) + 'y'
  if (/(ss|us|is)$/.test(x)) return x
  if (/(ches|shes|xes|sses|zes)$/.test(x)) return x.slice(0, -2)
  if (/s$/.test(x) && x.length > 3) return x.slice(0, -1)
  return x
}
export const plural = (w: string): string => (/(s|x|ch|sh)$/.test(w) ? w + 'es' : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + 'ies' : w + 's')
const title = (s: string) => s.replace(/(^|[\s_-])(\w)/g, (_, a, b) => (a ? ' ' : '') + b.toUpperCase()).trim()
const safeIdent = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24)

function entityNames(spec: string): string[] {
  const text = spec.toLowerCase().replace(/[^a-z0-9,;.\n\s/-]/g, ' ')
  const found: string[] = []
  const push = (raw: string) => {
    const words = raw.split(/[\s/-]+/).filter(Boolean)
    for (const w of words) {
      const s = singular(w)
      if (!/^[a-z]{3,20}$/.test(s) || FEATURE_WORDS.has(w) || FEATURE_WORDS.has(s)) continue
      if (!found.includes(s)) found.push(s)
    }
  }
  const clauses = [...text.matchAll(/(?:crud (?:for|on|of)|manage|track|store|keep track of|record|list of|catalogue of)\s+([^.;\n]+)/g)]
  for (const m of clauses) push(m[1]!.split(/\b(?:with|that|including|plus|so that|where)\b/)[0]!.replace(/\band\b/g, ',').split(',').join(' '))
  for (const k of Object.keys(KNOWN)) if (new RegExp(`\\b${k}s?\\b`).test(text) && !found.includes(k)) found.push(k)
  return found.filter((n) => !/^(tracker|manager)$/.test(n)).slice(0, 4)
}

export function appName(spec: string): { name: string; slug: string } {
  const heading = spec.match(/^\s*#\s+(.+)$/m)?.[1]
  const first = (heading ?? spec.split(/\n/).find((l) => l.trim()) ?? 'App').trim()
  const cut = first.split(/\b(?:with|that|which|where|for)\b/i)[0]!.replace(/[^A-Za-z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim()
  const name = title((cut || 'App').slice(0, 40))
  return { name: name || 'App', slug: safeIdent(name) || 'app' }
}

export function analyzeSpec(spec: string, answers: Record<string, string> = {}): AppModel {
  const text = spec.toLowerCase()
  const { name, slug } = appName(spec)
  let names = entityNames(spec)
  if (!names.length) names = ['item']
  const entities: Entity[] = names.map((n) => {
    const fields = (KNOWN[n] ?? GENERIC)()
    if (n === 'invoice' && answers.currency) { /* currency is a constraint, not a field */ }
    return { name: n, plural: plural(n), label: title(n), pluralLabel: title(plural(n)), fields }
  })
  const noLogin = /\b(no|without)\s+(login|auth|sign[- ]?in|accounts)\b/.test(text)
  const wantsAuth = !noLogin && /\b(login|log in|sign[- ]?in|auth|authentication|accounts?|passwords?)\b/.test(text)
  const authAnswer = answers.auth_method
  const auth: AppModel['auth'] = authAnswer === 'none' ? 'none' : authAnswer ? 'token' : wantsAuth ? 'token' : 'none'
  const csvAll = /\bcsv\b/.test(text)
  const csvExport = csvAll ? (entities.length > 1 && /csv (?:export )?(?:of|for) (\w+)/.test(text) ? entities.filter((e) => text.includes(`csv export of ${e.plural}`) || text.includes(`csv export for ${e.plural}`) || text.includes(`export ${e.plural}`)).map((e) => e.name) : entities.map((e) => e.name)) : []
  return {
    name, slug,
    summary: spec.replace(/^\s*#.*$/m, '').trim().split(/\n/)[0]?.slice(0, 200) || name,
    entities,
    auth,
    csvExport: csvExport.length || !csvAll ? csvExport : entities.map((e) => e.name),
    currency: answers.currency ?? (entities.some((e) => e.fields.some((x) => x.name === 'amount' || x.name === 'price')) ? 'USD' : null),
    storage: answers.storage === 'memory' ? 'memory' : 'file',
    roles: answers.roles === 'admin_user' ? ['admin', 'user'] : ['user'],
  }
}

// ---- clarifying questions ----------------------------------------------------------------------------------

export function proposeQuestions(spec: string): QuestionDraft[] {
  const text = spec.toLowerCase()
  const m = analyzeSpec(spec)
  const qs: QuestionDraft[] = []
  const contradictory = /\b(no|without)\s+(login|auth|sign[- ]?in|accounts)\b/.test(text) && /\b(login|log in|sign[- ]?in|accounts)\b/.test(text.replace(/\b(no|without)\s+(login|auth|sign[- ]?in|accounts)\b/g, ''))
  if (contradictory || /\b(login|log in|sign[- ]?in|auth|accounts?)\b/.test(text) || !/\bno login\b/.test(text)) {
    qs.push({ key: 'auth_method', prompt: contradictory ? 'The spec asks for both login and no login. How should people sign in?' : 'How should people sign in?', options: ['token', 'none'] })
  }
  qs.push({ key: 'storage', prompt: 'Where should the app keep its data?', options: ['file', 'memory'] })
  if (m.currency) qs.push({ key: 'currency', prompt: 'Which currency do amounts use?', options: ['USD', 'EUR', 'GBP', 'INR'] })
  qs.push({ key: 'roles', prompt: 'Which roles does the app need?', options: ['user', 'admin_user'] })
  if (m.csvExport.length) qs.push({ key: 'csv_columns', prompt: 'Should CSV exports include every field?', options: ['all_fields', 'summary_only'] })
  return qs.slice(0, 8)
}

// ---- requirements -------------------------------------------------------------------------------------------

const bodyFor = (e: Entity): Record<string, unknown> => Object.fromEntries(e.fields.map((x) => [x.name, x.sample]))
const authStep = (m: AppModel): SmokeStep[] => m.auth === 'token'
  ? [
      { method: 'POST', path: '/api/auth/register', body: { email: 'smoke-{{uniq}}@example.test', password: 'smoke-pass-12345' }, expectStatus: 201, save: { token: 'token' } },
    ]
  : []

export function proposeRequirements(spec: string, answers: Record<string, string>): RequirementDraft[] {
  const m = analyzeSpec(spec, answers)
  const out: RequirementDraft[] = []
  let n = 0
  const next = () => `R-${++n}`
  const useAuth = m.auth === 'token'
  for (const e of m.entities) {
    const body = bodyFor(e)
    out.push({
      ref: next(), kind: 'story', priority: 1,
      statement: `As a user I can create, view, edit and delete ${e.pluralLabel.toLowerCase()}.`,
      acceptance: [
        { text: `Creating a ${e.name} with its required fields returns 201 and the stored record.`, smoke: { id: `${e.name}-create`, steps: [...authStep(m), { method: 'POST', path: `/api/${e.plural}`, body, auth: useAuth, expectStatus: 201, save: { id: 'id' } }, { method: 'GET', path: `/api/${e.plural}/{{id}}`, auth: useAuth, expectStatus: 200 }] } },
        { text: `A ${e.name} missing a required field is rejected with 422 and a field error.`, smoke: { id: `${e.name}-validation`, steps: [...authStep(m), { method: 'POST', path: `/api/${e.plural}`, body: {}, auth: useAuth, expectStatus: 422 }] } },
        { text: `Deleting a ${e.name} removes it: a later lookup returns 404.`, smoke: { id: `${e.name}-delete`, steps: [...authStep(m), { method: 'POST', path: `/api/${e.plural}`, body, auth: useAuth, expectStatus: 201, save: { id: 'id' } }, { method: 'DELETE', path: `/api/${e.plural}/{{id}}`, auth: useAuth, expectStatus: 204 }, { method: 'GET', path: `/api/${e.plural}/{{id}}`, auth: useAuth, expectStatus: 404 }] } },
      ],
    })
  }
  if (useAuth) {
    out.push({
      ref: next(), kind: 'story', priority: 1,
      statement: 'As a visitor I can register and log in, and protected data needs a valid token.',
      acceptance: [
        { text: 'Registering returns a token; the same token reaches the API.', smoke: { id: 'auth-register', steps: [{ method: 'POST', path: '/api/auth/register', body: { email: 'reg-{{uniq}}@example.test', password: 'a-long-password-1' }, expectStatus: 201, save: { token: 'token' } }, { method: 'GET', path: `/api/${m.entities[0]!.plural}`, auth: true, expectStatus: 200 }] } },
        { text: 'Requests without a token get 401.', smoke: { id: 'auth-required', steps: [{ method: 'GET', path: `/api/${m.entities[0]!.plural}`, auth: false, expectStatus: 401 }] } },
        { text: 'A wrong password is rejected with 401.', smoke: { id: 'auth-wrong', steps: [{ method: 'POST', path: '/api/auth/register', body: { email: 'w-{{uniq}}@example.test', password: 'a-long-password-1' }, expectStatus: 201 }, { method: 'POST', path: '/api/auth/login', body: { email: 'w-{{uniq}}@example.test', password: 'not-the-password' }, expectStatus: 401 }] } },
      ],
    })
  }
  for (const name of m.csvExport) {
    const e = m.entities.find((x) => x.name === name)!
    out.push({
      ref: next(), kind: 'story', priority: 2,
      statement: `As a user I can export ${e.pluralLabel.toLowerCase()} as CSV.`,
      acceptance: [{ text: 'The export returns text/csv with a header row naming every field.', smoke: { id: `${e.name}-csv`, steps: [...authStep(m), { method: 'POST', path: `/api/${e.plural}`, body: bodyFor(e), auth: useAuth, expectStatus: 201 }, { method: 'GET', path: `/api/${e.plural}.csv`, auth: useAuth, expectStatus: 200, expectText: e.fields[0]!.name }] } }],
    })
  }
  out.push({
    ref: next(), kind: 'constraint', priority: 2,
    statement: `Data is kept ${m.storage === 'file' ? 'in a JSON file (path from DATA_FILE, with a default)' : 'in memory and is lost on restart'}.`,
    acceptance: [{ text: 'The app starts with no environment variables set beyond PORT.' }],
  })
  if (m.currency) out.push({ ref: next(), kind: 'constraint', priority: 3, statement: `Amounts are shown in ${m.currency}.`, acceptance: [{ text: `The UI labels amount columns with ${m.currency}.` }] })
  out.push({
    ref: next(), kind: 'nfr', priority: 2,
    statement: 'The app exposes a health endpoint and ships with automated tests.',
    acceptance: [{ text: 'GET /healthz returns 200 with {"status":"ok"}.', smoke: { id: 'health', steps: [{ method: 'GET', path: '/healthz', auth: false, expectStatus: 200, expectJson: { status: 'ok' } }] } }, { text: 'The test suite passes with at least one test per requirement.' }],
  })
  out.push({ ref: next(), kind: 'nfr', priority: 3, statement: 'Request bodies are limited to 100 KiB and malformed JSON returns 400.', acceptance: [{ text: 'Posting invalid JSON returns 400.', smoke: { id: 'bad-json', steps: [{ method: 'POST', path: `/api/${m.entities[0]!.plural}`, body: '{not json', auth: useAuth, expectStatus: useAuth ? 401 : 400 }] } }] })
  const non: string[] = []
  for (const mm of spec.toLowerCase().matchAll(/\b(?:no|without|not)\s+([a-z ]{3,40}?)(?=[.,;\n]|$|\s+(?:and|or)\b)/g)) {
    const t = mm[1]!.trim()
    if (!/^(login|auth|accounts?)\b/.test(t) && t.split(' ').length <= 4) non.push(t)
  }
  for (const t of [...new Set(non)].slice(0, 3)) out.push({ ref: next(), kind: 'non_goal', priority: 3, statement: `Out of scope: ${t}.`, acceptance: [] })
  out.push({ ref: next(), kind: 'non_goal', priority: 3, statement: 'Out of scope: production deployment, payments and third-party integrations.', acceptance: [] })
  return out
}

