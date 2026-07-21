import type { Metadata, Viewport } from 'next'
import { cookies } from 'next/headers'
import { GeistSans } from 'geist/font/sans'
import { GeistMono } from 'geist/font/mono'
import { THEME_COOKIE } from '@/lib/server/session'
import './globals.css'

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_URL ?? 'http://localhost:3000'),
  title: { default: 'Anvil: workflows that survive a crash', template: '%s | Anvil' },
  description: 'A durable workflow engine. Define steps and dependencies, run them on your own workers, and resume from the last checkpoint when anything dies.',
  icons: { icon: '/icon.svg' },
}
export const viewport: Viewport = { themeColor: [{ media: '(prefers-color-scheme: light)', color: '#f6f5f1' }, { media: '(prefers-color-scheme: dark)', color: '#0e1014' }] }

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get(THEME_COOKIE)?.value
  const attr = theme === 'light' || theme === 'dark' ? theme : undefined
  return (
    <html lang="en" data-theme={attr} className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        {children}
      </body>
    </html>
  )
}
