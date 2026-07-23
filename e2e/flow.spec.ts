import { expect, test, type Page } from '@playwright/test'

/** Set E2E_SHOTS to a folder to also save screenshots of the main pages (desktop and phone width) for a visual check. */
const SHOTS = process.env.E2E_SHOTS
async function shot(page: Page, name: string) { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }) }

const EMAIL = `e2e-${Date.now()}@example.test`
const PASSWORD = 'e2e-correct-horse-battery'

async function fill(page: Page, label: string | RegExp, value: string) { await page.getByLabel(label, { exact: false }).first().fill(value) }

test('public pages, signup, onboarding, spec to verified app, preview and export', async ({ page, context, browser }) => {
  // landing and public pages
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Write the spec')
  await shot(page, '01-landing')
  for (const [path, heading] of [['/explore', 'Explore finished builds'], ['/pricing', 'Pricing'], ['/about', 'About Anvil'], ['/contact', 'Contact'], ['/docs', 'Documentation']] as const) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toContainText(heading)
    await expect(page.getByRole('link', { name: 'Sign up' }).last()).toBeVisible()
  }
  await page.goto('/explore/invoice-tracker')
  await expect(page.getByText('Requirements, version 1')).toBeVisible()
  await expect(page.getByRole('img', { name: /task graph/i }).first()).toBeVisible()
  await shot(page, '02-explore-sample')

  // protected page sends a logged-out visitor to login, and back after login
  await page.goto('/app/some-workspace/projects')
  await expect(page).toHaveURL(/\/login\?next=/)

  // signup with the breached-password rule, then the check-your-email screen
  await page.goto('/pricing')
  await page.getByRole('link', { name: 'Choose Pro' }).click()
  await expect(page.getByText('You chose the Pro plan')).toBeVisible()
  await fill(page, 'Name', 'Ada Builder')
  await fill(page, 'Work email', EMAIL)
  await fill(page, 'Password', 'password1234')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.locator('p[role="alert"]')).toContainText('breached')
  await fill(page, 'Password', PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page).toHaveURL(/\/verify-email/)
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()

  // unverified people cannot enter the app
  await page.goto('/app')
  await expect(page).toHaveURL(/\/verify-email/)

  // verify through the dev outbox
  await page.goto(`/dev/mail?to=${encodeURIComponent(EMAIL)}`)
  await page.getByRole('link', { name: 'Open link' }).first().click()
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible()
  await page.getByRole('link', { name: 'Continue' }).click()

  // onboarding is forced
  await expect(page).toHaveURL(/\/onboarding\/profile/)
  await page.goto('/app')
  await expect(page).toHaveURL(/\/onboarding\/profile/)
  await fill(page, 'Organization', 'Acme Builds')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page).toHaveURL(/\/onboarding\/preferences/)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page).toHaveURL(/\/onboarding\/workspace/)
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(page).toHaveURL(/\/onboarding\/checklist/)
  await expect(page.getByText('Run your first build')).toBeVisible()
  await page.getByRole('button', { name: 'Finish onboarding' }).click()
  await expect(page).toHaveURL(/\/dashboard/)
  const ws = page.url().match(/\/app\/([^/]+)\//)![1]!
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible()
  await shot(page, '03-dashboard')

  // a logged-in person opening login goes to the dashboard; an unknown address goes to the dashboard too
  await page.goto('/login')
  await expect(page).toHaveURL(/\/dashboard/)
  await page.goto('/nowhere-to-be-found')
  await expect(page).toHaveURL(/\/dashboard/)

  // new project, questions, requirements
  await page.goto(`/app/${ws}/projects/new`)
  await fill(page, 'Project name', 'Invoice tracker')
  await fill(page, 'Spec', 'Invoice tracker with login, CRUD for clients and invoices, and CSV export.')
  await page.getByRole('button', { name: 'Create project' }).click()
  await expect(page).toHaveURL(/\/spec/)
  await expect(page.getByRole('heading', { name: 'Clarifying questions' })).toBeVisible()
  const selects = page.locator('select[name^="q:"]')
  const n = await selects.count()
  expect(n).toBeGreaterThan(2)
  for (let i = 0; i < n; i++) await selects.nth(i).selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Save answers' }).click()
  await expect(page.getByText('Answers saved.')).toBeVisible()
  await page.getByRole('button', { name: 'Draft requirements' }).click()
  await expect(page.getByRole('button', { name: /Approve version 1/ })).toBeVisible()
  await expect(page.getByText('R-1').first()).toBeVisible()
  await shot(page, '04-spec')
  await page.getByRole('button', { name: /Approve version 1/ }).click()
  await expect(page.getByRole('button', { name: 'Start build' })).toBeVisible()

  // start a clean build that needs plan approval
  await page.locator('select[name="scenario"]').selectOption('clean')
  await page.locator('select[name="approval"]').selectOption('require')
  await page.getByRole('button', { name: 'Start build' }).click()
  await expect(page).toHaveURL(/\/builds\/bld_/)
  await page.goto(`/app/${ws}/projects/invoice-tracker/plan`)
  await expect(page.getByText('The plan is waiting for you')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('img', { name: /Task graph/ }).first()).toBeVisible()
  await shot(page, '05-plan')
  await page.getByRole('button', { name: 'Approve plan and start' }).click()

  // the build runs to a verified result
  await page.goto(`/app/${ws}/projects/invoice-tracker/builds`)
  await page.getByRole('link', { name: '#1' }).click()
  await expect(page.getByText('Succeeded').first()).toBeVisible({ timeout: 150_000 })
  await shot(page, '06-timeline')
  await page.getByRole('link', { name: 'Verification' }).click()
  await expect(page.getByText('Requirement coverage')).toBeVisible()
  await shot(page, '07-verification')
  for (const check of ['install', 'build', 'test', 'boot', 'smoke']) await expect(page.getByRole('row', { name: new RegExp(`^${check} `) }).first()).toContainText('Passed')
  await page.getByRole('link', { name: 'Change sets' }).click()
  await page.getByRole('link', { name: /entity-client/ }).first().click()
  await expect(page.getByText('Review thread')).toBeVisible()
  await shot(page, '09-changeset')
  await page.goto(`/app/${ws}/projects/invoice-tracker/code/src/server.ts`)
  await expect(page.getByText('Machine-generated code')).toBeVisible()
  await shot(page, '08-code')

  // preview on its own origin, with the banner
  await page.goto(`/app/${ws}/projects/invoice-tracker/preview`)
  await page.getByRole('button', { name: 'Start preview' }).click()
  await expect(page.getByText('Preview is running.')).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Create share link' }).first().click()
  const link = (await page.locator('code').first().textContent())!.trim()
  expect(link).toMatch(/^http:\/\/prv_[0-9a-z]+\.localhost:\d+\/\?t=/)
  const pv = await context.newPage()
  await pv.goto(link)
  await expect(pv.getByText('Machine-generated preview from Anvil')).toBeVisible()
  await expect(pv.getByRole('heading', { name: 'Invoice Tracker' })).toBeVisible()
  const clean = await browser.newContext()
  const res = await (await clean.newPage()).goto(link.replace(/t=.*/, 't=forged.token.value'))
  expect(res?.status()).toBe(401)
  await clean.close()

  // export a zip with the password
  await page.goto(`/app/${ws}/exports`)
  await page.locator('input[name="password"]').first().fill(PASSWORD)
  await page.getByRole('button', { name: /Export Invoice tracker #1/ }).click()
  await expect(page.getByText('Machine-generated, unreviewed').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('link', { name: 'Download' })).toBeVisible()
  await shot(page, '10-exports')
  await page.setViewportSize({ width: 390, height: 844 })
  for (const [n, path] of [['m1-dashboard', 'dashboard'], ['m2-plan', 'projects/invoice-tracker/plan'], ['m3-timeline', 'projects/invoice-tracker/builds']] as const) { await page.goto(`/app/${ws}/${path}`); await shot(page, n) }
  await page.goto('/'); await shot(page, 'm0-landing')
  await page.setViewportSize({ width: 1280, height: 720 })

  // audit shows the destination, reviews are empty, then log out
  await page.goto(`/app/${ws}/audit?kind=export`)
  await expect(page.getByText('export.request').first()).toBeVisible()
  await page.goto(`/app/${ws}/reviews`)
  await expect(page.getByText('Nothing is waiting')).toBeVisible()
  await page.locator('summary', { hasText: 'Ada Builder' }).click()
  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page).toHaveURL(/\/login/)
})
