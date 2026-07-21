export interface HelpArticle { slug: string; title: string; body: string[]; tags: string[] }

export const HELP_ARTICLES: HelpArticle[] = [
  { slug: 'write-a-good-spec', title: 'Write a spec Anvil can build', tags: ['spec', 'requirements'], body: ['Name the things the app manages ("CRUD for clients and invoices"), say whether people log in, and mention exports such as CSV. One or two sentences are enough to start: the intake agent asks up to eight questions for the rest.', 'Keep the sentence shape of generated stories when you edit requirements, because the planner reads them to decide which parts of the app exist.'] },
  { slug: 'approve-the-plan', title: 'Review and approve the plan', tags: ['plan', 'tasks'], body: ['Open the Plan tab of a project after starting a build. Check the architecture decisions and the task graph, remove tasks you do not want (a task with dependents needs "remove with dependents"), edit titles and checks, then press Approve plan and start.', 'If the workspace policy is auto-start, the plan is approved for you and the build starts straight away.'] },
  { slug: 'build-is-partial', title: 'My build is partial', tags: ['verification', 'repair'], body: ['Partial means at least one check did not pass after the allowed repair cycles. Open the build, then Verification: every check has its output, and the coverage table shows which requirements have a passing test.', 'You can edit a requirement or a decision and start a delta build, or export the code anyway (it stays labelled partial).'] },
  { slug: 'escalated-review', title: 'A change set is waiting for a person', tags: ['review', 'escalation'], body: ['After three rounds of requested changes the agents stop. The build pauses and the change set shows in Reviews. A reviewer, admin or owner can approve it, ask for changes with a comment, or reject it, which fails that task.'] },
  { slug: 'merge-conflict', title: 'Merge conflicts', tags: ['merge', 'conflict'], body: ['If two tasks edit the same lines, the second change set cannot be rebased. Anvil creates a merge task, an agent resolves it, a reviewer checks the result and it merges. After two failed attempts the task fails and the build continues without it.'] },
  { slug: 'change-a-decision', title: 'Change an architecture decision mid-build', tags: ['decisions', 'pause'], body: ['Pause the build, open the Plan tab and change the storage or id_format decision, then resume. Tasks that depend on that decision are regenerated on top of the current repository.'] },
  { slug: 'previews', title: 'Previews and share links', tags: ['preview', 'sharing'], body: ['A preview needs a succeeded build. It runs on its own address with a banner that says the code is machine-generated. Share links are signed and expire (24 hours at most); the preview itself stops after two hours.'] },
  { slug: 'export-code', title: 'Export the code', tags: ['export', 'github'], body: ['Exports ask for your password. A zip is kept for 24 hours. GitHub export is simulated in this build and needs a connection in Security first. If your workspace asks for review, a reviewer approves the export before it is ready.'] },
  { slug: 'two-factor', title: 'Set up two-factor authentication', tags: ['security', 'account'], body: ['In Security, choose Set up, scan the secret with an authenticator app and enter a code. Save the recovery codes: each works once. At sign-in you can use an authenticator code, an emailed code or a recovery code.'] },
  { slug: 'plans', title: 'Plans, limits and billing', tags: ['billing', 'plans'], body: ['Plans differ by builds, tokens and sandbox minutes a month. Upgrading takes effect at once; downgrading or cancelling applies at the end of the period. Billing is simulated: no money moves.'] },
  { slug: 'delete-account', title: 'Deactivate or delete your account', tags: ['account', 'security'], body: ['Deactivating signs you out everywhere, cancels running builds and stops API keys. Your data is kept for 30 days and logging in offers reactivation. Deleting asks for your password and removes everything after a 7-day grace period.'] },
]

export function searchHelp(query: string): HelpArticle[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return HELP_ARTICLES
  return HELP_ARTICLES.map((a) => {
    const hay = `${a.title} ${a.tags.join(' ')} ${a.body.join(' ')}`.toLowerCase()
    const score = terms.reduce((s, t) => s + (hay.includes(t) ? (a.title.toLowerCase().includes(t) ? 3 : 1) : 0), 0)
    return { a, score, all: terms.every((t) => hay.includes(t)) }
  }).filter((x) => x.all).sort((x, y) => y.score - x.score).map((x) => x.a)
}
