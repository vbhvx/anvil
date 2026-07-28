# User flow as implemented

Paths are real routes. "Deviation" notes where this build differs from PROMPT.txt or SYSTEM_ARCH.md.

## 1. Entry and discovery (public)

- `/` landing: pitch, a task graph and a diff review rendered from the real planner and template code (a recorded sample, labelled), requirements, plan table, review loop, verification checks, controls, plans, Sign up and Log in.
- `/explore` and `/explore/[sample]`: three finished builds (invoice tracker, reading list, expense log). Each shows requirements, architecture decisions, task graph (SVG plus a list), a recorded build log and the report. Requirements and plan are computed by the planner; log and report are a transcript of a mock build.
- `/pricing`: Free, Pro, Team by builds, tokens and sandbox minutes a month; plan buttons go to `/signup?plan=...`.
- `/about`, `/contact` (a `mailto:` link, nothing stored), `/docs/*` (quick start, writing a spec, plans and tasks, reviews, verification, export, API). Every public page ends with a Sign up / Log in call to action.

## 2. Account access

- `/signup`: name, work email, password (12+ characters, offline check against a list of breached and common passwords plus pattern rules). A banner shows the plan chosen on Pricing. The account is created, a verification email goes to the dev outbox, the person lands on "Check your email".
- `/login`: email and password, Forgot password, Sign up, Google and GitHub buttons (only when configured). A deactivated account sees "Reactivate and log in". After login the person returns to the page they first tried (`?next=`, validated as same-origin) or to the dashboard, or to onboarding if unfinished.
- `/verify-email`: link verifies the address; the screen resends the link. Unverified people are redirected here from every `/app` and `/onboarding` page.
- 2FA (`/otp`): after a correct password when 2FA is on; authenticator code (own RFC 6238 TOTP), emailed 6-digit code or a backup code. Set up later in Security.
- Password recovery: `/forgot-password` then a reset link (15 minutes, single use), a new password, and every session is signed out.
- Rules: logged-out visitors on a protected page go to login and come back; a logged-in person opening login or signup goes to the dashboard; an unknown top-level address goes to the dashboard (logged in) or login (logged out); an unknown address inside a workspace goes to its dashboard; another workspace's ids are 404.

## 3. Onboarding (forced, four steps)

1. Profile: name, organization, role (founder, tech lead, developer, other).
2. Preferences: preferred stack (Next.js + TypeScript or FastAPI + Python), theme, notifications (review requests, build finished, verification failed).
3. Workspace setup: workspace name, default plan approval (require or auto-start), exports need a reviewer.
4. Launch checklist: nine items derived from real data (workspace, verify email, first project, answer the questions, approve requirements, approve the plan, run the first build, open the preview, export). "Finish onboarding" leads to the dashboard. Until finished, every page redirects to the current step.

## 4. The main chain (all under `/app/[ws]/`)

- **Dashboard**: projects, builds this month, reviews waiting, token spend, quick actions, the Get started checklist, plan usage meters, recent builds.
- **Projects** (`/projects`, `/projects/new`): paste a spec or upload Markdown or text documents (PDF and image extraction is not built). Documents are delimited as untrusted content.
- **Spec tab**: the intake agent asks up to 8 clarifying questions (contradictions raise a question); you answer; it drafts requirements v1 (stories, constraints, non-functional requirements, non-goals, each with acceptance criteria and smoke checks); you can edit statements and criteria and remove items (editing an approved set creates the next draft, 409 if someone else moved the version), then approve. The approved version stays in force until the next one is approved.
- **Plan tab**: architecture decisions and the planner's task graph (SVG and an equivalent list), validator problems and warnings. Before approval you can remove tasks (with or without dependents) and edit titles and checks; approve or reject. While a build is building or paused, the storage and id_format decisions can be changed and dependent tasks are regenerated.
- **Build tab / build page** (`/projects/[p]/builds/[id]/{timeline,tasks,changesets,verification,cost}`): live timeline over server-sent events (with polling fallback), pause, resume, cancel, per-task state, change sets with unified diffs and review threads (findings link to lines), the verification report with evidence and the requirement-to-task-to-file-to-test table, cost per agent. Escalated change sets (three rounds of requested changes) pause the build; a reviewer, admin or owner approves, asks for changes or rejects.
- **Code tab**: repository browser by ref (branch or commit), directories, files with line anchors, commit list. Rendered as text only.
- **Preview tab and Previews**: start a preview of a succeeded build; signed share links on an isolated origin; stop; expiry.
- **Exports**: zip or simulated GitHub, password confirmation, reviewer approval when the workspace policy asks for it, 24-hour expiry, "Machine-generated, unreviewed" until a person accepts.
- **Reviews**: the queue (escalated change sets and exports waiting) with a sidebar badge for people who can approve.
- **Analytics**: success rate, repair cycles, revised tasks, tokens, cost, sandbox time, requirement coverage, failure causes.
- **Audit**: searchable and filterable history (approvals, plans, exports with destination, keys, members, billing).
- **Notifications** (mark all read), **Inbox** (support threads: new, reply, close, reopen; replies are simulated), **Profile** (personal info, connected accounts, activity).
- Editing a requirement later: edit, approve the new version, start a build with "rebuild only impacted tasks": tasks whose requirements, parameters and decisions are unchanged are carried over.

## 5. Account and support management

- **Settings > Account**: name, language (stored; the UI is English only), time zone, theme, stack, notifications; workspace rename; workspace policies; delete workspace (owner, password and typed name).
- **Members and roles**: invite by emailed link (7 days), change role, remove. Roles: owner, admin, builder, reviewer, viewer (see the matrix in the docs). Deviation: builders cannot approve change sets or exports unless they also hold the reviewer role, which follows SYSTEM_ARCH 9.3; PROMPT.txt reads "reviewer or higher".
- **Billing**: Free, Pro, Team; usage meters; upgrade now, downgrade or cancel at period end (resume); simulated cards (Luhn check, brand and last four only); invoices.
- **Security**: 2FA with recovery codes, change password, sessions (revoke one or all others), API keys (project-scoped, scopes, password required, shown once, only a hash stored), GitHub export connection (separate, explicit step, simulated).
- **Help and support**: searchable articles and a support request form (creates an inbox thread).

## 6. Lifecycle

- Logout ends the session and clears the cookie.
- Deactivation (password): signs out everywhere, cancels running builds, stops API keys, keeps data 30 days; login offers reactivation.
- Deletion (password): 7-day grace period (cancellable by logging in), then the account, its sole-owner workspaces, projects, repositories, previews and keys are removed by the housekeeping job in `scripts/orchestrator.ts`.

## Deviations from PROMPT.txt and SYSTEM_ARCH.md

| Topic | As built |
|---|---|
| Model | Deterministic mock behind `LlmProvider`; no Anthropic or OpenAI calls |
| Generated stacks | Dependency-free TypeScript (Node `http`) and Python (`http.server`) apps following the two profiles' conventions; not Next.js or FastAPI |
| Sandbox | Local temp-directory backend with scrubbed child processes; not Firecracker or gVisor; no egress control |
| Orchestrator | In the web process (and optionally a second process), not a separate Fly service; lease and epoch fencing are real |
| Redis, R2, Resend, Stripe, Sentry, pgvector, OpenTelemetry | Not used: Postgres only, dev outbox, simulated billing. Retrieval is path and import-graph based, no embeddings |
| Go sandbox agent, registry proxy | Not built: installs are dependency-free and offline |
| RLS | Tenant scoping is enforced in queries and tested; Postgres row-level security is not enabled |
| Immutability triggers | UPDATE is blocked on `repo_objects`, `reviews`, `build_events`; DELETE is allowed so deleting a workspace can cascade |
| Webhooks | Outbound HMAC webhooks are not built |
| Attachments | Markdown and text only; no PDF extraction, no presigned upload |
| Embeddings and code retrieval | Not built |
| Scope extension approvals and dependency allow-list approvals | A task that writes outside its scope is refused (no extension flow); any dependency fails the install check |
| Browser editing of generated files | Not built |
| Success rule | Succeeded needs every check to pass (stricter than the minimum gate of install, build, one test run and boot) |
| Pagination | The REST API paginates builds by cursor; lists in the console are capped (100 to 200 rows) rather than paginated |
