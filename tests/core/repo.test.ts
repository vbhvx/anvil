import { beforeEach, describe, expect, it } from 'vitest'
import { q } from '@/lib/db'
import { newId } from '@/lib/ids'
import { DomainError } from '@/lib/errors'
import { withTx } from '@/lib/db'
import { applyFiles, commitScaffold, headOf, loadChangeFiles, mergeChangeSet, storeChangeSet } from '@/core/repo/changesets'
import { casRef, getBlob, getRef, snapshot, blobHash, getTree, diffTrees, listCommits, resolveRef } from '@/core/repo/store'
import { appendEvent, fenced, LeaseLostError } from '@/core/orchestrator/events'
import { acquireLease, heartbeat } from '@/core/orchestrator/lease'
import { makeApprovedProject, makeTenant, resetDb } from '../helpers/fixtures'

beforeEach(async () => { await resetDb() })

async function repoWithScaffold() {
  const f = await makeTenant('pro')
  const { project } = await makeApprovedProject(f)
  const repoId = (await q.one('SELECT repo_id FROM projects WHERE id=$1', [project.id])).repo_id as string
  const base = await commitScaffold(repoId, [{ path: 'src/a.ts', op: 'add', content: 'one\ntwo\nthree\nfour\nfive\nsix\nseven' }, { path: 'src/b.ts', op: 'add', content: 'b' }], 'test', 'scaffold')
  // a build and task to hang change sets on
  const set = await q.one('SELECT id FROM requirement_sets WHERE project_id=$1', [project.id])
  const buildId = newId('bld')
  await q.exec(`INSERT INTO builds (id, project_id, requirement_set_id, number, stack_profile) VALUES ($1,$2,$3,1,'next_ts')`, [buildId, project.id, set.id])
  const taskId = newId('tsk')
  await q.exec(`INSERT INTO tasks (id, build_id, key, title, kind, owner_agent) VALUES ($1,$2,'t','t','backend','a')`, [taskId, buildId])
  const propose = async (files: { path: string; op: 'add' | 'modify' | 'delete'; content?: string }[], status = 'approved', baseCommit = base) =>
    withTx((tx) => storeChangeSet(tx, { repoId, buildId, taskId, baseCommit, files, summary: 'cs', round: 1, author: 'a', status }))
  return { f, project, repoId, base, buildId, taskId, propose }
}

describe('virtual repository', () => {
  it('stores content-addressed blobs and trees scoped by repo, and commits form a log', async () => {
    const { repoId, base, f } = await repoWithScaffold()
    const snap = await snapshot(repoId, base)
    expect(snap.get('src/b.ts')).toBe('b')
    const other = await makeApprovedProject(f, 'Notes app. CRUD for notes. No login.')
    const otherRepo = (await q.one('SELECT repo_id FROM projects WHERE id=$1', [other.project.id])).repo_id as string
    // the same content hashes differently in another repository: no cross-tenant existence leak
    expect(blobHash(repoId, 'b')).not.toBe(blobHash(otherRepo, 'b'))
    expect((await q.rows('SELECT 1 FROM repo_objects WHERE repo_id=$1 AND hash=$2', [otherRepo, blobHash(repoId, 'b')])).length).toBe(0)
    await expect(getBlob(otherRepo, blobHash(repoId, 'b'))).rejects.toThrow(/not found/i)
    expect((await listCommits(repoId, base)).map((c) => c.message)).toEqual(['scaffold'])
    expect(await resolveRef(repoId, 'main')).toBe(base)
    expect(await resolveRef(repoId, base.slice(0, 10))).toBe(base)
    expect(await resolveRef(repoId, 'zz')).toBeNull()
    expect(diffTrees(await getTree(repoId, (await q.one('SELECT tree_hash FROM commits WHERE hash=$1', [base])).tree_hash), new Map()).map((d) => d.op)).toEqual(['delete', 'delete'])
  })

  it('repo objects, reviews and build events are append-only', async () => {
    const { repoId, buildId, propose } = await repoWithScaffold()
    await expect(q.exec(`UPDATE repo_objects SET content='x' WHERE repo_id=$1`, [repoId])).rejects.toThrow(/append-only/)
    const cs = await propose([{ path: 'src/b.ts', op: 'modify', content: 'b2' }])
    await q.exec(`INSERT INTO reviews (id, change_set_id, reviewer_agent, prompt_hash, round, verdict) VALUES ('rev_x', $1, 'r', 'h', 1, 'approve')`, [cs])
    await expect(q.exec(`UPDATE reviews SET verdict='reject' WHERE id='rev_x'`)).rejects.toThrow(/append-only/)
    await q.exec(`INSERT INTO build_events (build_id, seq, type) VALUES ($1, 1, 'x')`, [buildId])
    await expect(q.exec(`UPDATE build_events SET type='y' WHERE build_id=$1`, [buildId])).rejects.toThrow(/append-only/)
  })

  it('a change set merges only if approved; a fast-forward moves main and records the commit', async () => {
    const { repoId, base, propose } = await repoWithScaffold()
    const draft = await propose([{ path: 'src/b.ts', op: 'modify', content: 'b2' }], 'in_review')
    await expect(mergeChangeSet(repoId, draft, 'a')).rejects.toMatchObject({ code: 'INVALID_STATE', extra: { code: 'not_approved' } })
    const rejected = await propose([{ path: 'src/b.ts', op: 'modify', content: 'b3' }], 'rejected')
    await expect(mergeChangeSet(repoId, rejected, 'a')).rejects.toMatchObject({ extra: { code: 'not_approved' } })
    const ok = await propose([{ path: 'src/b.ts', op: 'modify', content: 'b2' }, { path: 'src/new.ts', op: 'add', content: 'n' }])
    const r = await mergeChangeSet(repoId, ok, 'a')
    expect(r).toMatchObject({ ok: true, rebased: false })
    expect((await snapshot(repoId, (await headOf(repoId))!.commit)).get('src/new.ts')).toBe('n')
    expect((await headOf(repoId))!.commit).not.toBe(base)
    expect(await mergeChangeSet(repoId, ok, 'a')).toMatchObject({ ok: true, alreadyMerged: true }) // idempotent
    const files = await loadChangeFiles(repoId, ok)
    expect(files.map((x) => x.op).sort()).toEqual(['add', 'modify'])
  })

  it('a stale base is rebased by three-way merge, or marked stale on conflict', async () => {
    const { repoId, propose } = await repoWithScaffold()
    const a = await propose([{ path: 'src/a.ts', op: 'modify', content: 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven' }])
    const b = await propose([{ path: 'src/a.ts', op: 'modify', content: 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN' }]) // same base, other end of the file
    const c = await propose([{ path: 'src/a.ts', op: 'modify', content: 'uno\ntwo\nthree\nfour\nfive\nsix\nseven' }]) // same line as a
    expect(await mergeChangeSet(repoId, a, 'x')).toMatchObject({ ok: true, rebased: false })
    expect(await mergeChangeSet(repoId, b, 'x')).toMatchObject({ ok: true, rebased: true })
    const head = (await snapshot(repoId, (await headOf(repoId))!.commit)).get('src/a.ts')
    expect(head).toBe('ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN')
    const conflict = await mergeChangeSet(repoId, c, 'x')
    expect(conflict).toMatchObject({ ok: false, reason: 'conflict' })
    expect((await q.one('SELECT status, conflict FROM change_sets WHERE id=$1', [c])).status).toBe('stale')
    await expect(mergeChangeSet(repoId, c, 'x')).rejects.toMatchObject({ extra: { code: 'stale_base' } })
  })

  it('two merges racing on main both land: the loser loses the CAS and rebases', async () => {
    const { repoId, propose } = await repoWithScaffold()
    const sets = await Promise.all(Array.from({ length: 6 }, (_, i) => propose([{ path: `src/gen${i}.ts`, op: 'add', content: `g${i}` }])))
    const results = await Promise.all(sets.map((s) => mergeChangeSet(repoId, s, 'racer')))
    expect(results.every((r) => r.ok)).toBe(true)
    const snap = await snapshot(repoId, (await headOf(repoId))!.commit)
    for (let i = 0; i < 6; i++) expect(snap.get(`src/gen${i}.ts`)).toBe(`g${i}`)
    expect((await getRef(repoId, 'main'))!.version).toBe(7) // scaffold + six merges, every ref move versioned
    expect(await casRef(repoId, 'main', 1, (await headOf(repoId))!.commit)).toBe(false) // stale version loses
    expect(applyFiles(new Map([['a', '1']]), [{ path: 'a', op: 'delete' }, { path: 'b', op: 'add', content: '2' }])).toEqual(new Map([['b', '2']]))
  })
})

describe('build lease and fencing', () => {
  it('a stale orchestrator cannot append events after a takeover', async () => {
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    const set = await q.one('SELECT id FROM requirement_sets WHERE project_id=$1', [project.id])
    const id = newId('bld')
    await q.exec(`INSERT INTO builds (id, project_id, requirement_set_id, number, stack_profile) VALUES ($1,$2,$3,1,'next_ts')`, [id, project.id, set.id])
    const a = (await acquireLease(id, 'orch-a', 60_000))!
    expect(a.epoch).toBe(1)
    expect(await acquireLease(id, 'orch-b', 60_000)).toBeNull() // lease is held
    await fenced(id, a.epoch, (tx) => appendEvent(tx, id, a.epoch, { type: 'still.mine' }))
    const b = (await acquireLease(id, 'orch-b', 60_000, true))!
    expect(b.epoch).toBe(2)
    await expect(fenced(id, a.epoch, (tx) => appendEvent(tx, id, a.epoch, { type: 'zombie.write' }))).rejects.toBeInstanceOf(LeaseLostError)
    await expect(heartbeat(a)).rejects.toBeInstanceOf(LeaseLostError)
    await fenced(id, b.epoch, (tx) => appendEvent(tx, id, b.epoch, { type: 'new.owner' }))
    const types = (await q.rows('SELECT type FROM build_events WHERE build_id=$1 ORDER BY seq', [id])).map((r) => r.type)
    expect(types).toEqual(['lease.acquired', 'still.mine', 'lease.acquired', 'new.owner'])
    // an expired lease can be taken without force
    await q.exec(`UPDATE builds SET lease_expires_at = now() - interval '1 second' WHERE id=$1`, [id])
    expect((await acquireLease(id, 'orch-c', 60_000))!.epoch).toBe(3)
    expect(DomainError).toBeDefined()
  })
})
