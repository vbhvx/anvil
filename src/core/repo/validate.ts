import { DomainError } from '@/lib/errors'

export const MAX_FILE_BYTES = 256 * 1024
export const MAX_CHANGESET_FILES = 100

export interface ProposedFile { path: string; op: 'add' | 'modify' | 'delete'; content?: string }

/** Normalise a repository path; throws for anything that could escape the repository or touch git internals. */
export function normalizePath(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 300) throw bad('Empty or overlong path.')
  if (raw.includes('\0') || raw.includes('\\') || /[\r\n]/.test(raw)) throw bad(`Illegal characters in path "${raw.slice(0, 60)}".`)
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) throw bad(`Absolute paths are not allowed: ${raw}`)
  const parts: string[] = []
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') throw bad(`Path escapes the repository: ${raw}`)
    parts.push(seg)
  }
  if (!parts.length) throw bad('Empty path.')
  if (parts.some((s) => s.toLowerCase() === '.git')) throw bad(`Writes to .git are not allowed: ${raw}`)
  return parts.join('/')
}

const bad = (m: string) => new DomainError('VALIDATION', m, { code: 'path_invalid' })

/** Secret-like files are refused outright: the only env file allowed is the placeholder template. */
export const isForbiddenPath = (p: string) => {
  const name = p.split('/').pop()!.toLowerCase()
  return (name.startsWith('.env') && name !== '.env.example') || /\.(pem|key|p12|pfx)$/.test(name) || name === 'id_rsa' || name === '.npmrc'
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, 'private key block'],
  [/AKIA[0-9A-Z]{16}/, 'AWS access key id'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'GitHub token'],
  [/\bsk-[A-Za-z0-9]{24,}\b/, 'API secret key'],
  [/\b(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*['"][^'"\s]{8,}['"]/i, 'hard-coded credential'],
]

const isTestPath = (p?: string) => Boolean(p && /(^|\/)tests?\//.test(p))

/** Test files legitimately contain throwaway passwords, so the generic credential rule skips them; real key formats still match. */
export function scanSecrets(content: string, path?: string): string[] {
  const hits: string[] = []
  for (const [re, label] of SECRET_PATTERNS) {
    if (label === 'hard-coded credential' && isTestPath(path)) continue
    if (re.test(content)) hits.push(label)
  }
  return hits
}

/** Match a path against scope globs: `dir/**` (any depth), `*.ext`-style single segment globs, or an exact path. */
export function inScope(path: string, scope: string[]): boolean {
  if (!scope.length) return true
  return scope.some((g) => {
    if (g === path) return true
    if (g.endsWith('/**')) return path.startsWith(g.slice(0, -2))
    if (g.includes('*')) {
      const re = new RegExp('^' + g.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$')
      return re.test(path)
    }
    return false
  })
}

export interface ValidationIssue { path: string; rule: 'path' | 'scope' | 'size' | 'forbidden' | 'secret' | 'binary' | 'limit'; message: string }

/**
 * Validate a proposed change set before it is stored: normalised, in-scope paths, size caps, no forbidden files,
 * no binary content, no secrets. Returns the normalised files and any issues (an empty list means the set may be stored).
 */
export function validateChangeSet(files: ProposedFile[], scope: string[]): { files: ProposedFile[]; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = []
  if (files.length > MAX_CHANGESET_FILES) issues.push({ path: '*', rule: 'limit', message: `A change set can touch at most ${MAX_CHANGESET_FILES} files (got ${files.length}).` })
  const out: ProposedFile[] = []
  const seen = new Set<string>()
  for (const f of files) {
    let path: string
    try { path = normalizePath(f.path) } catch (e) { issues.push({ path: String(f.path).slice(0, 80), rule: 'path', message: (e as Error).message }); continue }
    if (seen.has(path)) { issues.push({ path, rule: 'path', message: 'The same path appears twice.' }); continue }
    seen.add(path)
    if (isForbiddenPath(path)) issues.push({ path, rule: 'forbidden', message: 'Secret-bearing files (.env, keys, .npmrc) are not allowed. Use placeholders such as process.env.NAME.' })
    if (!inScope(path, scope)) issues.push({ path, rule: 'scope', message: `Outside the task's allowed paths (${scope.join(', ')}).` })
    if (f.op !== 'delete') {
      const c = f.content ?? ''
      if (Buffer.byteLength(c) > MAX_FILE_BYTES) issues.push({ path, rule: 'size', message: `File is larger than ${MAX_FILE_BYTES / 1024} KiB.` })
      if (c.includes('\0')) issues.push({ path, rule: 'binary', message: 'Binary content is not allowed.' })
      for (const s of scanSecrets(c, path)) issues.push({ path, rule: 'secret', message: `Looks like a ${s}.` })
    }
    out.push({ ...f, path })
  }
  return { files: out, issues }
}
