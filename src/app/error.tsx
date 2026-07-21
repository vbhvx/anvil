'use client'
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main id="main" className="grid min-h-dvh place-items-center px-4">
      <div className="max-w-md text-center"><h1 className="text-3xl font-semibold">Something went wrong</h1><p className="mt-3 text-ink-2">The error was logged{error.digest ? `. Reference: ${error.digest}` : ''}.</p>
        <button onClick={reset} className="mt-6 h-10 rounded-lg bg-accent px-4 text-sm font-medium text-accent-ink">Try again</button></div>
    </main>
  )
}
