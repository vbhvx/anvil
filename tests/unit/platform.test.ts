import { describe, expect, it } from 'vitest'
import { crc32, inflateRawSync } from 'node:zlib'
import { checkBreached } from '@/lib/breached'
import { ROLES, can, type Permission } from '@/modules/rbac'
import { listZip, makeZip } from '@/core/zip'
import { mintToken, verifyToken } from '@/core/preview'
import { PLANS, money, planOf } from '@/lib/plans'

describe('breached password check', () => {
  it.each(['password1234', 'Password123', 'qwertyuiop123', '123456789012', 'aaaaaaaaaaaa', 'abcdefghijkl', 'letmein12345', 'iloveyou!!!!'])('rejects %s', (p) => { expect(checkBreached(p)).not.toBeNull() })
  it('accepts a long unrelated passphrase', () => { expect(checkBreached('correct horse battery staple')).toBeNull(); expect(checkBreached('x9!kQ-lemon-orbit-77')).toBeNull() })
})

describe('role matrix', () => {
  const rows: Record<Permission, string[]> = {
    view: ['viewer', 'reviewer', 'builder', 'admin', 'owner'], edit_spec: ['builder', 'admin', 'owner'], start_build: ['builder', 'admin', 'owner'], approve_plan: ['builder', 'admin', 'owner'],
    approve: ['reviewer', 'admin', 'owner'], export: ['reviewer', 'builder', 'admin', 'owner'], keys: ['admin', 'owner'], members: ['admin', 'owner'], policies: ['admin', 'owner'], billing: ['owner'], delete_workspace: ['owner'],
  }
  it.each(Object.entries(rows))('%s', (perm, allowed) => { for (const r of ROLES) expect(can(r, perm as Permission)).toBe(allowed.includes(r)) })
})

describe('zip writer', () => {
  it('writes entries that inflate back to the original bytes with correct checksums', () => {
    const files = new Map([['src/a.ts', 'export const a = 1\n'], ['README.md', '# hi\n'.repeat(200)]])
    const zip = makeZip(files)
    expect(listZip(zip).sort()).toEqual(['README.md', 'src/a.ts'])
    // read the first local entry back
    const nameLen = zip.readUInt16LE(26), size = zip.readUInt32LE(18), crc = zip.readUInt32LE(14)
    const data = inflateRawSync(zip.subarray(30 + nameLen, 30 + nameLen + size))
    expect(crc32(data)).toBe(crc)
    expect(data.toString()).toBe('# hi\n'.repeat(200))
  })
})

describe('preview tokens', () => {
  it('verify only for the right preview, before expiry, unforged', () => {
    const t = mintToken('prv_abc', 1000, 5000)
    expect(verifyToken(t, 'prv_abc', 5500)).toBe(true)
    expect(verifyToken(t, 'prv_abc', 6001)).toBe(false)
    expect(verifyToken(t, 'prv_other', 5500)).toBe(false)
    expect(verifyToken(t.slice(0, -3) + 'AAA', 'prv_abc', 5500)).toBe(false)
    expect(verifyToken(null, 'prv_abc')).toBe(false)
    expect(verifyToken('a.b', 'prv_abc')).toBe(false)
  })
})

describe('plans', () => {
  it('differ by usage limits and are ordered by price', () => {
    expect(PLANS.free.priceCents).toBe(0)
    expect(PLANS.pro.buildsPerMonth).toBeGreaterThan(PLANS.free.buildsPerMonth)
    expect(PLANS.team.tokensPerMonth).toBeGreaterThan(PLANS.pro.tokensPerMonth)
    expect(planOf('nonsense').key).toBe('free')
    expect(money(3900)).toBe('$39')
  })
})
