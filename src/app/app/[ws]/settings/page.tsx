import { redirect } from 'next/navigation'
export default async function S({ params }: { params: Promise<{ ws: string }> }) { redirect(`/app/${(await params).ws}/settings/account`) }
