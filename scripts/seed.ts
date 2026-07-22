import { q, closePool } from '@/lib/db'
import { signup, getUserById, markChecklist } from '@/modules/identity'
import { createWorkspace } from '@/modules/workspaces'
import { answerQuestions, approveRequirements, createProject, generateRequirements, listQuestions } from '@/modules/projects'
import { resolveTenant } from '@/modules/workspaces'

/**
 * Development seed: a verified, onboarded demo user with a Pro workspace and one project whose requirements are
 * approved, ready for "Start build". Refuses to run in production. The password below is for local use only.
 */
if (process.env.NODE_ENV === 'production') { console.error('Refusing to seed in production.'); process.exit(1) }
const EMAIL = 'demo@anvil.example', PASSWORD = 'demo-passphrase-2026'
const exists = await q.one('SELECT id FROM users WHERE lower(email)=$1', [EMAIL])
if (exists) { console.log(`Demo user already exists: ${EMAIL}`); await closePool(); process.exit(0) }
const { userId } = await signup({ name: 'Demo Builder', email: EMAIL, password: PASSWORD })
await q.exec(`UPDATE users SET email_verified_at=now(), onboarding_done=true, onboarding_step='checklist', company='Demo Studio', role_title='tech_lead' WHERE id=$1`, [userId])
const user = (await getUserById(userId))!
const ws = await createWorkspace(user, 'Demo Studio', { plan: 'pro' })
await q.exec(`UPDATE subscriptions SET plan='pro' WHERE workspace_id=$1`, [ws.id])
const tenant = (await resolveTenant(userId, ws.slug))!
const project = await createProject(tenant, user, { name: 'Invoice tracker', spec: 'Invoice tracker with login, CRUD for clients and invoices, and CSV export.', stack: 'next_ts' })
const qs = await listQuestions(project.id)
await answerQuestions(tenant, user, project, Object.fromEntries(qs.map((x) => [x.key, (x.options as string[])[0]!])))
const set = await generateRequirements(tenant, user, project)
await approveRequirements(tenant, user, project, set.version)
await markChecklist(userId, 'seeded')
console.log(`Seeded. Log in as ${EMAIL} / ${PASSWORD}\nWorkspace: /app/${ws.slug}/dashboard`)
await closePool()
