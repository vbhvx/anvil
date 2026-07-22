import Link from 'next/link'
import { PageHeader } from '@/components/app/shell'
import { SettingsTabs } from './tabs'

export default async function SettingsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ ws: string }> }) {
  const { ws } = await params
  return (<><PageHeader title="Settings" sub={<>Account, members, billing, security and help. <Link href={`/app/${ws}/profile`} className="text-accent underline">Your profile</Link></>} /><SettingsTabs ws={ws} /><div className="mt-6">{children}</div></>)
}
