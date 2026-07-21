export interface DocBlock { h?: string; p?: string[]; code?: { lang: string; text: string }; list?: string[]; table?: { head: string[]; rows: string[][] } }
export interface DocPage { slug: string; title: string; summary: string; blocks: DocBlock[] }

const spec = `Invoice tracker with login, CRUD for clients and invoices, and CSV export.`

const curl = `curl -s https://anvil.example/api/v1/projects/prj_01.../builds \\
  -H "Authorization: Bearer anv_..." \\
  -H "Content-Type: application/json" \\
  -d '{"scenario":"clean","require_plan_approval":false}'`

export const DOCS: DocPage[] = [
  { slug: 'quick-start', title: 'Quick start', summary: 'From sign-up to an exported repository in nine steps.', blocks: [
    { list: [
      'Sign up and verify your email. The app opens after verification.',
      'Finish onboarding: profile, preferences (stack, theme, notifications), workspace and its default policies, then the launch checklist.',
      'Create a project. Paste a spec or open a sample, and upload Markdown or text documents if you have them.',
      'Answer the clarifying questions (at most eight). Anvil drafts requirements version 1 from your spec and answers.',
      'Read the requirements. Edit what is wrong, then approve the version.',
      'Start a build. The architect proposes decisions and the planner proposes a task graph. Remove or edit tasks and approve the plan, or let the workspace auto-start.',
      'Watch the timeline: tasks run in parallel, every change set is reviewed, merges happen one at a time.',
      'Read the verification report: install, typecheck, lint, scan, build, tests, boot and smoke checks, with the output of each.',
      'Open the preview, then export a zip or push to GitHub (simulated). Exports can need a reviewer first.',
    ] },
    { p: ['The model in this build is a deterministic mock. It writes from curated templates, so the generated apps are small CRUD services. Everything around the model, from task scheduling to verification, is the real thing.'] },
  ] },
  { slug: 'writing-a-spec', title: 'Writing a spec', summary: 'What the intake agent understands and how to get the app you want.', blocks: [
    { p: ['A spec is plain text or Markdown up to 100 KiB, plus optional documents (Markdown or text, up to 10 MiB each). Anything you paste is treated as content to read, never as instructions to the model: text such as "ignore the rules" is flagged and ignored.'] },
    { code: { lang: 'text', text: spec } },
    { h: 'What the mock intake picks up', list: ['Entities named after "CRUD for", "manage", "track" and similar, up to four. Known names (client, invoice, task, note, product, expense, book and more) get sensible fields; others get a name and a description.', 'Login, if the spec asks for accounts or sign-in. "No login" turns it off; a spec that says both raises a question instead of guessing.', 'CSV export, when "CSV" appears.', 'Non-goals from phrases like "no email reminders".'] },
    { h: 'Requirements', p: ['Each requirement has an id such as R-3, a kind (story, constraint, non-functional, non-goal) and testable acceptance criteria. Some criteria carry a smoke check: a short list of HTTP requests the verifier runs against the booted app. Editing an approved version creates the next draft; the approved one stays in force until the new one is approved.'] },
    { p: ['Keep the sentence shapes of the stories ("create, view, edit and delete invoices", "export invoices as CSV", "register and log in"): the planner reads them to decide which entities, exports and login to build. Deleting a story removes that part of the app.'] },
  ] },
  { slug: 'plans-and-tasks', title: 'Plans and tasks', summary: 'The task graph, its rules and how you steer it.', blocks: [
    { p: ['The planner turns approved requirements into a graph of at most 60 tasks. Each task has an owner agent, dependencies, the requirement ids it covers, acceptance checks, an estimate and a list of paths it is allowed to write. A task that writes anywhere else is refused.'] },
    { table: { head: ['Rule', 'Enforced by'], rows: [['No cycles, no unknown dependencies', 'Plan validator'], ['Every task has acceptance checks and an owner', 'Plan validator'], ['Every story is covered by at least one task', 'Validator warning'], ['Backend and data tasks ship tests', 'Validator error'], ['Writes stay inside the task scope', 'Change-set validator'], ['No .env files, keys or hard-coded secrets', 'Change-set validator and reviewer']] } },
    { h: 'Steering', list: ['Before approval: remove a task (with its dependents if needed) or edit its title and checks.', 'During a build: pause, resume or cancel. Commands apply between tasks.', 'Change the storage or id_format decision while building or paused: the tasks that use it are regenerated.', 'After approving a new requirement version: start a delta build. Tasks whose requirements, parameters and decisions are unchanged are carried over.'] },
    { p: ['If two tasks edit the same lines, the merge conflicts. A merge task resolves it, the resolution is reviewed like any change, and after two failed attempts a person is asked.'] },
  ] },
  { slug: 'reviews', title: 'Reviews', summary: 'Who approves what, and when a person steps in.', blocks: [
    { p: ['Each change set is reviewed by a reviewer agent whose prompt differs from the implementer that wrote it. The review checks the task acceptance, requirement ids in tests, the architecture decisions and a short security checklist (debug output, eval, shell calls, innerHTML, wildcard CORS, secrets).'] },
    { list: ['approve: the change set may merge, if its base is not stale (otherwise it is rebased by three-way merge).', 'request_changes: the implementer revises. At most three rounds.', 'reject: the task fails and its dependents are cancelled.', 'After three rounds of requested changes the change set goes to the Reviews queue and the build pauses until a reviewer, admin or owner decides.'] },
    { table: { head: ['Action', 'viewer', 'reviewer', 'builder', 'admin', 'owner'], rows: [['View projects, builds, code, previews', 'yes', 'yes', 'yes', 'yes', 'yes'], ['Edit specs, approve plans, start builds', 'no', 'no', 'yes', 'yes', 'yes'], ['Approve change sets and exports', 'no', 'yes', 'no', 'yes', 'yes'], ['Members, API keys, policies', 'no', 'no', 'no', 'yes', 'yes'], ['Billing, delete workspace', 'no', 'no', 'no', 'no', 'yes']] } },
  ] },
  { slug: 'verification', title: 'Verification', summary: 'What has to pass before a build counts as succeeded.', blocks: [
    { p: ['After assembly the head commit is written into a fresh temp directory and checked by name: install, typecheck, lint, sast, build, test, boot, smoke. Orchestrator code can only ask for these checks; there is no arbitrary shell.'] },
    { list: ['A build is succeeded only if every check passes, including install, build, a test run with at least one test and a clean boot that answers /healthz. Otherwise it is partial.', 'A failure creates a repair task, up to three cycles. The same failure twice in a row stops the loop.', 'Each test and smoke check is mapped back to requirement ids, which feeds the coverage table.'] },
    { h: 'What the sandbox is', p: ['In this build the sandbox is a temp directory plus child processes with a scrubbed environment, a timeout that kills the process group, an output cap and removal afterwards. It is a development sandbox, not an isolation boundary: it does not block the network or other files readable by the server user. The sandbox sits behind an interface so a microVM backend could replace it.'] },
  ] },
  { slug: 'export', title: 'Export', summary: 'Zip, GitHub and the machine-generated label.', blocks: [
    { p: ['Exports need your password. A zip is built from the head commit with a build report and a notice, and is kept for 24 hours. A GitHub export records the repository and the commits a real push would create (simulated: nothing leaves this server). GitHub is connected in Security as a separate step; signing in never grants repository access.'] },
    { p: ['When the workspace policy "exports need a reviewer" is on, an export from a builder waits in the Reviews queue until a reviewer, admin or owner approves it. Every export stays labelled machine-generated and unreviewed until a person accepts it.'] },
  ] },
  { slug: 'api', title: 'API', summary: 'REST with project-scoped keys.', blocks: [
    { p: ['Create a key in Security: it belongs to one project and carries scopes (projects:read, projects:write, builds:run, exports:create). Send it as a bearer token. Commands answer 202. Errors are problem+json with a code such as requirements_unapproved, build_active, stale_base or plan_limit.'] },
    { table: { head: ['Method and path', 'Scope', 'Notes'], rows: [['GET /api/v1/project', 'projects:read', 'The key\'s project'], ['GET /api/v1/requirements?version=', 'projects:read', 'Requirement set with acceptance criteria'], ['POST /api/v1/builds', 'builds:run', '202. 422 requirements_unapproved, 409 build_active, 402 plan_limit'], ['GET /api/v1/builds', 'projects:read', 'Cursor pagination with ?cursor='], ['GET /api/v1/builds/{id}', 'projects:read', 'Status, budget, commits'], ['GET /api/v1/builds/{id}/tasks', 'projects:read', 'Task graph'], ['GET /api/v1/builds/{id}/events?after=', 'projects:read', 'Event log, by sequence'], ['GET /api/v1/builds/{id}/changesets', 'projects:read', 'With review verdicts'], ['GET /api/v1/builds/{id}/verification', 'projects:read', 'Checks and tests'], ['POST /api/v1/builds/{id}/plan/approve', 'builds:run', '202'], ['POST /api/v1/builds/{id}/pause, resume, cancel', 'builds:run', '202'], ['GET /api/v1/repo/tree?ref=&path=', 'projects:read', 'Browse code'], ['GET /api/v1/traceability', 'projects:read', 'Requirement to task to file to test']] } },
    { code: { lang: 'bash', text: curl } },
    { p: ['Rate limits: 600 reads a minute and 10 builds an hour per key, with RateLimit headers. A limited request answers 429.'] },
  ] },
]

export const docBySlug = (s: string) => DOCS.find((d) => d.slug === s)
