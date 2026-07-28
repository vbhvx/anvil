<!-- senior-loop -->
# Anvil
A requirements-to-application platform.

## Stack
Next.js, React, PostgreSQL (`pg`), Tailwind CSS, TypeScript, Zod, Vitest, Playwright

## Run locally
```bash
npm install
cp -n .env.example .env.local   # then fill it in
createdb anvil
npm run db:migrate
npm run db:seed
npm run dev
npm run orchestrator   # separate terminal
```

## Check your work
```bash
npm test
npm run typecheck
npm run lint
# focused: test:unit, test:int, test:core, test:e2e
```
Tests DROP or TRUNCATE data. Run them only against a scratch database (`build_anvil`). Uses `TEST_DATABASE_URL` (`E2E_DATABASE_URL` for e2e).

## Layout
- `db/`
- `e2e/`
- `scripts/`
- `src/`: app, components, core, lib, modules
- `tests/`: core, helpers, integration, unit

## Rules
- Before writing code, explain your plan in plain English and wait for my OK.
- Make small changes: one slice a user can do end to end, readable in about two minutes.
- Never delete or rewrite files I did not mention.
- No new libraries, and no changes to stored data shapes, without asking.
- If the same bug survives two fixes, stop and tell me what you learned so I can restart clean.
- Money and quantities are stored as integer minor units (`spent_cost_micros`, `cost_micros`, `amount_cents`). Keep each column's type and never do this math in floating point.
- In your summary, point me to every changed line that touches money, deletes or reshapes data, controls access, or sends data outside the app.

## Done means
Tests and typecheck pass where the project has them, and I have opened the page and seen it work.
