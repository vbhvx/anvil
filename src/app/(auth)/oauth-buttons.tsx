import { configuredProviders } from '@/modules/oauth'
import { buttonClass } from '@/components/ui/button'

export function OAuthButtons({ next }: { next?: string }) {
  const providers = configuredProviders()
  if (!providers.length) return null
  return (
    <div className="mt-6 grid gap-2">
      <p className="text-center text-[13px] text-muted">or continue with</p>
      {providers.map((p) => <a key={p} href={`/api/auth/oauth/${p}/start${next ? `?next=${encodeURIComponent(next)}` : ''}`} className={buttonClass('secondary', 'md', 'w-full')}>{p === 'google' ? 'Google' : 'GitHub'}</a>)}
    </div>
  )
}
