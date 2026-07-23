import { describe, expect, it } from 'vitest'
import { inScope, isForbiddenPath, normalizePath, scanSecrets, validateChangeSet, MAX_CHANGESET_FILES } from '@/core/repo/validate'

describe('path normalisation', () => {
  it('cleans harmless paths', () => { expect(normalizePath('src//a/./b.ts')).toBe('src/a/b.ts') })
  it.each(['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a\\b', 'a\0b', '.git/config', 'src/.GIT/hooks', '', 'a\nb'])('refuses %j', (p) => { expect(() => normalizePath(p)).toThrow() })
})
describe('scope, forbidden files and secrets', () => {
  it('matches globs', () => {
    expect(inScope('docs/a/b.md', ['docs/**'])).toBe(true)
    expect(inScope('src/x.ts', ['docs/**', 'src/x.ts'])).toBe(true)
    expect(inScope('src/routes/a.ts', ['src/routes/*.ts'])).toBe(true)
    expect(inScope('src/routes/deep/a.ts', ['src/routes/*.ts'])).toBe(false)
    expect(inScope('package.json', ['src/**'])).toBe(false)
  })
  it('forbids env files and keys but allows the placeholder template', () => {
    for (const p of ['.env', '.env.local', 'config/.env.production', 'id_rsa', 'cert.pem', 'x.key', '.npmrc']) expect(isForbiddenPath(p)).toBe(true)
    expect(isForbiddenPath('.env.example')).toBe(false)
  })
  it('finds secrets, but not throwaway passwords in tests', () => {
    expect(scanSecrets('const k = "AKIAABCDEFGHIJKLMNOP"')).toContain('AWS access key id')
    expect(scanSecrets('-----BEGIN RSA PRIVATE KEY-----')).toContain('private key block')
    expect(scanSecrets("password = 'hunter2hunter2'", 'src/a.ts')).toContain('hard-coded credential')
    expect(scanSecrets("password: 'long-enough-pass'", 'test/a.test.ts')).toEqual([])
    expect(scanSecrets('const x = process.env.PASSWORD')).toEqual([])
  })
})
describe('change set validation', () => {
  it('normalises and accepts a clean set', () => {
    const r = validateChangeSet([{ path: 'src//a.ts', op: 'add', content: 'x' }], ['src/**'])
    expect(r.issues).toEqual([]); expect(r.files[0]!.path).toBe('src/a.ts')
  })
  it('collects every rule it breaks', () => {
    const big = 'x'.repeat(257 * 1024)
    const r = validateChangeSet([
      { path: '../escape.ts', op: 'add', content: 'x' }, { path: '.env', op: 'add', content: 'A=1' }, { path: 'src/big.ts', op: 'add', content: big },
      { path: 'other/a.ts', op: 'add', content: 'x' }, { path: 'src/bin.ts', op: 'add', content: 'a\0b' }, { path: 'src/s.ts', op: 'add', content: 'token = "abcdefghijk"' }, { path: 'src/dup.ts', op: 'add', content: '' }, { path: 'src/dup.ts', op: 'add', content: '' },
    ], ['src/**', '.env'])
    expect(new Set(r.issues.map((i) => i.rule))).toEqual(new Set(['path', 'forbidden', 'size', 'scope', 'binary', 'secret']))
  })
  it('caps the number of files', () => {
    const files = Array.from({ length: MAX_CHANGESET_FILES + 1 }, (_, i) => ({ path: `src/f${i}.ts`, op: 'add' as const, content: '' }))
    expect(validateChangeSet(files, ['src/**']).issues.some((i) => i.rule === 'limit')).toBe(true)
  })
})
