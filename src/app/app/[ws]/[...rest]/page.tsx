import { redirect } from 'next/navigation'

/** An unknown address inside a workspace you belong to goes to its dashboard. */
export default async function UnknownInWorkspace({ params }: { params: Promise<{ ws: string }> }) { redirect(`/app/${(await params).ws}/dashboard`) }
