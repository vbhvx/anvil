import { redirect } from 'next/navigation'
export default async function ProjectIndex({ params }: { params: Promise<{ ws: string; proj: string }> }) { const { ws, proj } = await params; redirect(`/app/${ws}/projects/${proj}/spec`) }
