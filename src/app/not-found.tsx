import { LinkButton } from '@/components/ui/button'

export default function NotFound() {
  return (
    <main id="main" className="grid min-h-dvh place-items-center px-4">
      <div className="max-w-md text-center"><h1 className="text-3xl font-semibold">That page does not exist</h1><p className="mt-3 text-ink-2">It may have moved, or you may not have access to it.</p><div className="mt-6"><LinkButton href="/app">Go to the console</LinkButton></div></div>
    </main>
  )
}
