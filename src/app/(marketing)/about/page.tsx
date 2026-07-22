import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'About' }

const P = [
  ['Reviewed', 'No change reaches the repository because one agent wrote it. A different agent, with its own prompt, reads it against the task, the requirements and the architecture decisions. After three rounds a person decides.'],
  ['Verified', 'A build is succeeded only after install, build, tests and a clean start in a sandbox. Anything less is partial, and the report shows the output of each check. Passing generated tests does not prove the app does what you meant; they are written by the same system.'],
  ['Labelled as machine-generated', 'Every file, change set and export says so until a person accepts it. Anvil does not assess licences or provenance of generated code.'],
  ['Untrusted by default', 'Generated apps never run in the Anvil process. They run in a sandbox with a scrubbed environment and a timeout, and previews are served from their own origin with a signed link that expires.'],
  ['Recorded', 'Every step is an appended event with a cause when it fails: model, tooling, infrastructure, user or policy. "Anvil failed" is kept apart from "the spec could not be built".'],
]

export default function About() {
  return (
    <>
      <div className="mx-auto max-w-3xl px-4 py-14 sm:px-6">
        <h1 className="text-4xl font-semibold sm:text-5xl">About Anvil</h1>
        <p className="mt-4 text-lg text-ink-2">Anvil turns a specification into a small working application with coordinated agents: one plans, others design and write, others review, and the result is assembled and run before you hear it worked.</p>
        <h2 className="mt-10 text-2xl font-semibold">Principles</h2>
        <dl className="mt-4 grid gap-6">{P.map(([t, d]) => <div key={t}><dt className="font-semibold">{t}</dt><dd className="mt-1 text-ink-2">{d}</dd></div>)}</dl>
        <h2 className="mt-10 text-2xl font-semibold">What this build is</h2>
        <p className="mt-3 text-ink-2">A working reference implementation. The orchestrator, the virtual repository with three-way merges, the review gating, the sandboxed verification and the account system are real and tested. The model is a deterministic mock that writes from curated templates, so apps come out small and predictable. Billing, email, support and GitHub are simulated, and no real AI service is called.</p>
        <p className="mt-3 text-ink-2">Scope in version 1: small greenfield web apps, in two stack profiles. Generated apps have no third-party dependencies, so they install and run offline.</p>
      </div>
    </>
  )
}
