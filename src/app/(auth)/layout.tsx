import { Wordmark } from '@/components/brand'

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center"><Wordmark /></div>
        <main id="main" className="rounded-2xl border border-line bg-surface p-6 shadow-lift sm:p-8">{children}</main>
      </div>
    </div>
  )
}
