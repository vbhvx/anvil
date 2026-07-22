import { redirect } from 'next/navigation'
export default async function BuildIndex({ params }: { params: Promise<{ ws: string; proj: string; id: string }> }) { const { ws, proj, id } = await params; redirect(`/app/${ws}/projects/${proj}/builds/${id}/timeline`) }
