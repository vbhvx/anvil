# Anvil

A requirements-to-application platform. You give it a spec; a planner breaks it into a task graph, architecture and implementation agents write the code against shared project context, reviewer agents check every change set, and the result is assembled, built, run and verified in a sandbox before it is called a success. This repository is a working reference build of that system: the orchestration, the virtual repository, the review gating, the sandboxed verification and the whole account and workspace layer are real and tested. The model is not: see **Simulation boundaries**.

Every generated file, change set and export is labelled machine-generated and unreviewed until a person accepts it.

## Stack

- Next.js 15 (App Router) with React 19, Tailwind 4, TypeScript. One service: web, API and build orchestrator share the Postgres database.
- PostgreSQL 16 for everything: identity, tenancy, projects, requirement versions, append-only build events, tasks, change sets, reviews, the content-addressed virtual repository (blobs, trees, commits, compare-and-swap refs), sandbox runs, verification results, previews, exports.
- Vitest (unit, integration, pipeline) and Playwright (browser flow). `node:test` and Python `unittest` inside the generated apps.
- Dependencies are kept small: `pg`, `zod`, `@node-rs/argon2`, `qrcode`, `typescript` (also used to type-check generated apps), `geist`, `clsx`, `tailwind-merge`.

## How it works

```
spec + answers -> requirements vN (approved) -> architect decisions -> planner task graph (validated, editable, approved)
  -> scaffold commit c0 -> tasks run in parallel (default 3) -> implementer -> change set -> reviewer (different prompt) -> merge queue (three-way merge, CAS on refs/main)
  -> assembling -> verifying in a sandbox: install, typecheck, lint, sast, build, test, boot, smoke -> repair tasks (bounded) -> succeeded | partial
```

- `src/core/repo`: content-addressed objects scoped by repo id, diff3 text merge, tree merge, change-set validation (paths, scope, size, secrets, forbidden files), CAS refs.
- `src/core/agents`: the provider interface and typed protocol (zod), the deterministic mock provider, spec analysis, the planner and validator, curated templates for the two stack profiles.
- `src/core/orchestrator`: event appends fenced by a lease epoch, the lease, the gateway (budget reservation, protocol repair, backoff), context packs, the build runner, the report.
- `src/core/sandbox`: the sandbox interface, the local-process backend, the named verification checks, static lint and SAST.
- `src/core/preview.ts`: preview ingress on its own origin with signed, expiring tokens.
- `src/modules`: services (identity, workspaces, projects, builds, previews, exports, reviews, billing, keys, insights, ...).
- `src/app`: the website, the account flow and the console. REST API at `/api/v1` (project-scoped keys), server-sent events at `/api/builds/[id]/stream`.

## Run it

Requirements: Node 22+, Python 3 (for the FastAPI profile's checks), a local Postgres.

```sh
cp .env.example .env.local        # fill DATABASE_URL, SESSION_PEPPER, ENCRYPTION_KEY (32+ characters each)
createdb anvil
npm install
npm run db:migrate
npm run db:seed                   # optional: demo@anvil.example with an approved project
npm run dev                       # web, API and the in-process orchestrator
npm run orchestrator              # optional second process: takes over builds whose orchestrator died, runs housekeeping
```

Email never leaves the machine: it lands in the development outbox at `/dev/mail`.

## Test, build

```sh
npm run typecheck
npm run lint
npm test              # unit, integration and pipeline tests against a scratch database (TEST_DATABASE_URL, default build_anvil)
npm run build
npm run test:e2e      # Playwright against a production build; creates and resets its own database (E2E_DATABASE_URL)
```

Tests only ever touch the database named by `TEST_DATABASE_URL` / `E2E_DATABASE_URL` and temp directories named `anvil-sbx-*`.

## Environment

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `SESSION_PEPPER`, `ENCRYPTION_KEY` | 32+ characters each: token hashing pepper, TOTP secret encryption |
| `APP_URL` | public origin (cookies are `Secure` and `__Host-` prefixed when https) |
| `ANVIL_ROOT` | install directory, to find `typescript` for generated-app checks (default: cwd) |
| `PREVIEW_PORT`, `PREVIEW_TTL_MS` | preview ingress port (0 = any free) and preview lifetime |
| `DEV_MAIL` | keep `/dev/mail` on in a production build |
| `GOOGLE_*`, `GITHUB_*` | OAuth client id and secret; a button appears only when both are set |

## Simulation boundaries (binding)

- **No AI service is called.** `MockProvider` implements the `LlmProvider` interface and writes from curated templates keyed by role, task and the approved requirements. A real adapter would implement the same interface. Faults (a review revision, a merge conflict, a boot failure, an unfixable defect, malformed output, a rate limit) are scripted so the interesting paths run on purpose.
- **Generated apps are small CRUD services**, dependency-free (Node `http` or Python `http.server`), so install, type-check, build, test and boot run offline. The profiles keep the names "Next.js + TypeScript" and "FastAPI + Python" from the product spec; the generated code follows their language and layout conventions but does not use those frameworks.
- **The sandbox is a development sandbox, not an isolation boundary.** It writes generated files only into a fresh temp directory, runs only named binaries with a scrubbed environment, a timeout that kills the process group and an output cap, and removes the directory afterwards. It does not block network access or files the server user can read. It sits behind the `SandboxProvider` interface; a microVM backend would replace it.
- **Billing is a simulation**: no payment provider is called; card numbers are checked for format and only brand and last four digits are stored. Invoices are records.
- **GitHub export is simulated**: connecting records an account name; an export records the repository and commits a push would create.
- **Email goes to the dev outbox.** OAuth is implemented (authorization code with PKCE) but only shows when configured and was never run against a provider.
- Preview isolation is a separate origin (`prv_x.localhost:port`) with signed tokens; in production it would be its own registrable domain.

See `docs/USER_FLOW.md` for the user flow as implemented and every deviation from the spec.
