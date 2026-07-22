import { redirect } from 'next/navigation'
export default async function Version({ params }: { params: Promise<{ ws: string; proj: string; v: string }> }) { const { ws, proj, v } = await params; redirect(`/app/${ws}/projects/${proj}/spec?v=${encodeURIComponent(v)}`) }
