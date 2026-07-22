import { redirect } from 'next/navigation'

export default async function WsIndex({ params }: { params: Promise<{ ws: string }> }) { redirect(`/app/${(await params).ws}/dashboard`) }
